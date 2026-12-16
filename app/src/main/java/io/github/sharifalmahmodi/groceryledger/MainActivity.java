package io.github.sharifalmahmodi.groceryledger;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.util.Collections;

/**
 * Single-Activity, platform-only shell for the offline grocery ledger.
 *
 * <p>The whole UI is a local page loaded from {@code file:///android_asset/}.
 * The manifest declares no permissions at all (no INTERNET), navigation and
 * subresource loads outside the asset folder are refused here as well, and
 * the only way data leaves the app is a file or share sheet the user picks
 * through the Storage Access Framework.
 *
 * <p>The JavaScript bridge is {@code window.AndroidBridge}; its fixed
 * contract is documented in {@code docs/BRIDGE.md}. Keep the two in sync.
 */
public class MainActivity extends Activity {

    private static final String TAG = "GroceryLedger";
    private static final String ASSET_HOME = "file:///android_asset/index.html";
    private static final String ASSET_PREFIX = "file:///android_asset/";

    private static final String STATE_FILE = "state.json";
    private static final String STATE_BACKUP_FILE = "state.json.bak";
    private static final String STATE_TEMP_FILE = "state.json.tmp";
    private static final String BACKUP_TEMP_FILE = "state.json.bak.tmp";

    private static final int REQUEST_EXPORT = 4101;
    private static final int REQUEST_IMPORT = 4102;

    /** Refuse absurd imports instead of running an old phone out of memory. */
    private static final int MAX_IMPORT_BYTES = 20 * 1024 * 1024;

    private static final Charset UTF_8 = Charset.forName("UTF-8");

    private WebView webView;
    private final Object stateLock = new Object();

    // Export content waiting for the user to pick a destination in the SAF
    // picker. Touched only on the UI thread.
    private String pendingExportContent;
    private boolean backCheckInProgress;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        configureWebView(webView);
        setContentView(webView);
        webView.loadUrl(ASSET_HOME);
    }

    private void configureWebView(WebView view) {
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);

        // Assets stay readable through file:///android_asset even with file
        // access off; everything else on disk is closed to the page.
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);

        // No network, twice over: no INTERNET permission in the manifest,
        // and network loads blocked in the WebView itself.
        settings.setBlockNetworkLoads(true);
        settings.setBlockNetworkImage(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);

        // The bridge file is the only store. DOM storage is off so no code
        // can quietly come to depend on localStorage (see docs/BRIDGE.md).
        settings.setDomStorageEnabled(false);
        settings.setDatabaseEnabled(false);
        settings.setSaveFormData(false);
        settings.setGeolocationEnabled(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(false);
        }

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                String url = request.getUrl() == null ? "" : request.getUrl().toString();
                // true = we handled it, i.e. the navigation does not happen.
                return !isAllowedPageUrl(url);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v,
                                                              WebResourceRequest request) {
                String url = request.getUrl() == null ? "" : request.getUrl().toString();
                if (isAllowedResourceUrl(url)) {
                    return null; // let the WebView load the bundled asset
                }
                return new WebResourceResponse(
                        "text/plain", "UTF-8", 403, "Blocked",
                        Collections.<String, String>emptyMap(),
                        new ByteArrayInputStream(new byte[0]));
            }
        });

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                Log.d(TAG, "console: " + message.message()
                        + " (" + message.sourceId() + ":" + message.lineNumber() + ")");
                return true;
            }
            // No onShowFileChooser: importing goes through the bridge, so the
            // page never gets a raw file picker of its own.
        });

        // Downloads would be a second, uncontrolled export path.
        view.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) ->
                Log.w(TAG, "blocked download: " + url));

        view.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
    }

    private static boolean isAssetUrl(String url) {
        return url != null
                && url.startsWith(ASSET_PREFIX)
                && url.indexOf("/../") < 0
                && !url.endsWith("/..");
    }

    private static boolean isAllowedPageUrl(String url) {
        return isAssetUrl(url) || "about:blank".equals(url);
    }

    private static boolean isAllowedResourceUrl(String url) {
        // data:/blob: are produced by the page itself (e.g. a generated
        // image) and never touch the network or the filesystem.
        return isAssetUrl(url)
                || "about:blank".equals(url)
                || (url != null && (url.startsWith("data:") || url.startsWith("blob:")));
    }

    // ------------------------------------------------------------------ back

    @Override
    public void onBackPressed() {
        if (webView == null || backCheckInProgress) {
            return;
        }
        backCheckInProgress = true;
        // The page gets first say: close a sheet/dialog, go up one screen,
        // and return true if it consumed the press.
        webView.evaluateJavascript(
                "(function(){try{return !!(window.__handleBack && window.__handleBack());}"
                        + "catch(e){return false;}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        backCheckInProgress = false;
                        if ("true".equals(value)) {
                            return;
                        }
                        if (webView != null && webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            MainActivity.super.onBackPressed();
                        }
                    }
                });
    }

    @Override
    protected void onPause() {
        super.onPause();
        // Optional hook: let the page flush anything it has not saved yet
        // before Android can kill the process in the background.
        if (webView != null) {
            webView.evaluateJavascript(
                    "window.__onAppPause && window.__onAppPause();", null);
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("AndroidBridge");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ------------------------------------------------- SAF export and import

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_EXPORT) {
            finishExport(resultCode, data);
        } else if (requestCode == REQUEST_IMPORT) {
            finishImport(resultCode, data);
        }
    }

    private void finishExport(int resultCode, Intent data) {
        String content = pendingExportContent;
        pendingExportContent = null;
        Uri uri = data == null ? null : data.getData();
        if (resultCode != RESULT_OK || uri == null) {
            callExportDone(false, "أُلغي الحفظ");
            return;
        }
        if (content == null) {
            callExportDone(false, "لا يوجد محتوى لحفظه");
            return;
        }
        OutputStream out = null;
        try {
            out = getContentResolver().openOutputStream(uri, "wt");
            if (out == null) {
                throw new IOException("openOutputStream returned null");
            }
            out.write(content.getBytes(UTF_8));
            out.flush();
            callExportDone(true, "تم الحفظ");
        } catch (Exception e) {
            Log.e(TAG, "export failed", e);
            callExportDone(false, "فشل الحفظ: " + safeMessage(e));
        } finally {
            closeQuietly(out);
        }
    }

    private void finishImport(int resultCode, Intent data) {
        Uri uri = data == null ? null : data.getData();
        if (resultCode != RESULT_OK || uri == null) {
            callImportError("أُلغي الاستيراد");
            return;
        }
        InputStream in = null;
        try {
            in = getContentResolver().openInputStream(uri);
            if (in == null) {
                throw new IOException("openInputStream returned null");
            }
            byte[] bytes = readBounded(in, MAX_IMPORT_BYTES);
            callImportText(decodeUtf8Strict(bytes));
        } catch (CharacterCodingException e) {
            callImportError("الملف ليس نصًا بترميز UTF-8");
        } catch (Exception e) {
            Log.e(TAG, "import failed", e);
            callImportError("فشل الاستيراد: " + safeMessage(e));
        } finally {
            closeQuietly(in);
        }
    }

    // ------------------------------------------- calling back into JavaScript

    /** Must be called on the UI thread. */
    private void evaluate(String script) {
        if (webView != null) {
            webView.evaluateJavascript(script, null);
        }
    }

    private void callExportDone(final boolean ok, final String message) {
        runOnUiThread(() -> evaluate(
                "window.__onExportDone && window.__onExportDone("
                        + ok + ", " + JSONObject.quote(message) + ");"));
    }

    private void callImportText(final String text) {
        // JSONObject.quote does the string escaping: quotes, backslashes,
        // newlines and control characters in a backup file cannot break out
        // of the string literal or inject script.
        runOnUiThread(() -> evaluate(
                "window.__onImportText && window.__onImportText("
                        + JSONObject.quote(text) + ");"));
    }

    private void callImportError(final String message) {
        runOnUiThread(() -> evaluate(
                "window.__onImportError && window.__onImportError("
                        + JSONObject.quote(message) + ");"));
    }

    // ---------------------------------------------------------------- bridge

    /**
     * {@code window.AndroidBridge}. Methods run on a WebView binder thread,
     * not the UI thread, so anything that touches the UI hops threads first.
     * Only the methods below are exposed to JavaScript.
     */
    public class AndroidBridge {

        /**
         * The saved state as a JSON string, or {@code ""} when nothing has
         * been saved yet. If the main file is missing, empty or not valid
         * JSON, the previous copy ({@code state.json.bak}) is tried before
         * giving up, so one bad write cannot wipe a shop's ledger.
         */
        @JavascriptInterface
        public String loadState() {
            synchronized (stateLock) {
                String main = readValidJsonFile(new File(getFilesDir(), STATE_FILE));
                if (main != null) {
                    return main;
                }
                String backup = readValidJsonFile(new File(getFilesDir(), STATE_BACKUP_FILE));
                return backup == null ? "" : backup;
            }
        }

        /**
         * Atomically replaces the saved state. The new JSON is written to a
         * temp file and fsynced, the current file is copied to
         * {@code state.json.bak}, then the temp file is renamed over the
         * main file. Invalid JSON is refused outright, so a bug in the page
         * cannot overwrite good data with garbage.
         *
         * @return true only when the new state is on disk
         */
        @JavascriptInterface
        public boolean saveState(String json) {
            if (json == null || !isValidJsonDocument(json)) {
                Log.w(TAG, "saveState refused: not a JSON object/array");
                return false;
            }
            synchronized (stateLock) {
                File dir = getFilesDir();
                File temp = new File(dir, STATE_TEMP_FILE);
                File main = new File(dir, STATE_FILE);
                try {
                    writeAndSync(temp, json.getBytes(UTF_8));
                    if (main.isFile() && main.length() > 0) {
                        File backupTemp = new File(dir, BACKUP_TEMP_FILE);
                        writeAndSync(backupTemp, readFileBytes(main));
                        renameOver(backupTemp, new File(dir, STATE_BACKUP_FILE));
                    }
                    return renameOver(temp, main);
                } catch (Exception e) {
                    Log.e(TAG, "saveState failed", e);
                    // Leave the main file exactly as it was.
                    //noinspection ResultOfMethodCallIgnored
                    temp.delete();
                    return false;
                }
            }
        }

        /**
         * Opens the system "create document" picker and writes
         * {@code content} as UTF-8 to the file the user chooses. The result
         * arrives in {@code window.__onExportDone(ok, message)}; cancelling
         * the picker reports {@code ok = false}.
         */
        @JavascriptInterface
        public void exportFile(final String filename, final String content,
                               final String mimeType) {
            runOnUiThread(() -> {
                if (content == null) {
                    callExportDone(false, "لا يوجد محتوى لحفظه");
                    return;
                }
                if (pendingExportContent != null) {
                    callExportDone(false, "هناك عملية حفظ جارية");
                    return;
                }
                pendingExportContent = content;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(safeMimeType(mimeType));
                intent.putExtra(Intent.EXTRA_TITLE, safeFilename(filename));
                try {
                    startActivityForResult(intent, REQUEST_EXPORT);
                } catch (ActivityNotFoundException e) {
                    pendingExportContent = null;
                    callExportDone(false, "لا يوجد تطبيق ملفات على هذا الهاتف");
                }
            });
        }

        /**
         * Opens the system "open document" picker, reads the chosen file as
         * strict UTF-8 (20 MB maximum) and hands it to
         * {@code window.__onImportText(text)}. Any failure, including
         * cancelling, goes to {@code window.__onImportError(message)}.
         * The picker is not filtered by type: backup files are reported with
         * odd MIME types on many phones and a filter would grey them out.
         */
        @JavascriptInterface
        public void importTextFile() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(intent, REQUEST_IMPORT);
                } catch (ActivityNotFoundException e) {
                    callImportError("لا يوجد تطبيق ملفات على هذا الهاتف");
                }
            });
        }

        /** Manual, user-driven share sheet for plain text. Nothing is sent. */
        @JavascriptInterface
        public void shareText(final String text) {
            if (text == null || text.trim().isEmpty()) {
                return;
            }
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_SEND);
                intent.setType("text/plain");
                intent.putExtra(Intent.EXTRA_TEXT, text);
                try {
                    startActivity(Intent.createChooser(intent, "مشاركة"));
                } catch (ActivityNotFoundException e) {
                    Log.w(TAG, "no app can receive shared text", e);
                }
            });
        }

        /** versionName from the package, e.g. {@code "0.1.0"}. */
        @JavascriptInterface
        public String appVersion() {
            try {
                PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
                return info.versionName == null ? "" : info.versionName;
            } catch (Exception e) {
                return "";
            }
        }
    }

    // ------------------------------------------------------------ file helpers

    private static boolean isValidJsonDocument(String json) {
        String trimmed = json.trim();
        try {
            if (trimmed.startsWith("{")) {
                new JSONObject(trimmed);
                return true;
            }
            if (trimmed.startsWith("[")) {
                new JSONArray(trimmed);
                return true;
            }
        } catch (Exception e) {
            return false;
        }
        return false;
    }

    private static String readValidJsonFile(File file) {
        try {
            if (!file.isFile() || file.length() == 0) {
                return null;
            }
            String text = decodeUtf8Strict(readFileBytes(file));
            return isValidJsonDocument(text) ? text : null;
        } catch (Exception e) {
            Log.w(TAG, "could not read " + file.getName(), e);
            return null;
        }
    }

    private static byte[] readFileBytes(File file) throws IOException {
        InputStream in = new FileInputStream(file);
        try {
            return readBounded(in, MAX_IMPORT_BYTES);
        } finally {
            closeQuietly(in);
        }
    }

    private static byte[] readBounded(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = in.read(buffer)) != -1) {
            if (out.size() + read > maxBytes) {
                throw new IOException("file larger than " + (maxBytes / (1024 * 1024)) + " MB");
            }
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private static void writeAndSync(File file, byte[] bytes) throws IOException {
        FileOutputStream out = new FileOutputStream(file);
        try {
            out.write(bytes);
            out.flush();
            out.getFD().sync();
        } finally {
            closeQuietly(out);
        }
    }

    /**
     * rename(2) on Android replaces the destination atomically.
     * java.nio.file.Files would say this more clearly but only exists from
     * API 26, and this app runs on API 24.
     */
    private static boolean renameOver(File from, File to) {
        if (from.renameTo(to)) {
            return true;
        }
        // Should not happen on internal storage; fall back rather than lose
        // the write, knowing the .bak copy still exists.
        if (to.exists() && !to.delete()) {
            return false;
        }
        return from.renameTo(to);
    }

    private static String decodeUtf8Strict(byte[] bytes) throws CharacterCodingException {
        CharsetDecoder decoder = UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
        return decoder.decode(ByteBuffer.wrap(bytes)).toString();
    }

    private static String safeFilename(String filename) {
        if (filename == null) {
            return "grocery-ledger-backup.json";
        }
        String cleaned = filename.replaceAll("[/\\\\\\p{Cntrl}]", "-").trim();
        return cleaned.isEmpty() ? "grocery-ledger-backup.json" : cleaned;
    }

    private static String safeMimeType(String mimeType) {
        if (mimeType == null) {
            return "text/plain";
        }
        String trimmed = mimeType.trim();
        // ACTION_CREATE_DOCUMENT wants a concrete type, not */*.
        return trimmed.matches("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+") ? trimmed : "text/plain";
    }

    private static String safeMessage(Exception e) {
        String message = e.getMessage();
        return message == null || message.isEmpty() ? e.getClass().getSimpleName() : message;
    }

    private static void closeQuietly(InputStream in) {
        if (in != null) {
            try {
                in.close();
            } catch (IOException ignored) {
                // Nothing useful left to do.
            }
        }
    }

    private static void closeQuietly(OutputStream out) {
        if (out != null) {
            try {
                out.close();
            } catch (IOException ignored) {
                // Nothing useful left to do.
            }
        }
    }
}
