# بناء التطبيق

هيكل أندرويد أصلي بـJava فقط: نشاط واحد، بلا AndroidX، بلا أي اعتماد خارجي،
وبلا أي إذن. الواجهة صفحة محلية في `app/src/main/assets/`.

## الأدوات المطلوبة

| الأداة | الإصدار المستخدم في الإثبات المحلي | المصدر |
|---|---|---|
| Eclipse Temurin JDK | 17 (17.0.21.1+2) | Adoptium |
| Android command-line tools | 11076708 (sdkmanager 12.0) | Google، `dl.google.com` |
| Android SDK Platform | android-35، مراجعة 2 | Google |
| Android SDK Build-Tools | 35.0.0 | Google |
| Gradle | 8.9 (عبر الـwrapper) | `services.gradle.org` |
| Android Gradle Plugin | 8.7.3 | مستودع Google Maven |

`compileSdk` و`targetSdk` 35، و`minSdk` 24 (أندرويد 7.0) لأن هواتف المحلات
القديمة هي الهدف؛ كل واجهات المنصة المستخدمة موجودة على 24، وكود Java يتجنب
`java.nio.file` (API 26+) عمدًا.

## البناء

```bash
export JAVA_HOME=/path/to/jdk-17
export ANDROID_HOME=/path/to/android-sdk
echo "sdk.dir=$ANDROID_HOME" > local.properties   # غير ملتزم في git
./gradlew --no-daemon assembleDebug
```

الناتج: `app/build/outputs/apk/debug/app-debug.apk` — موقع بمفتاح debug
المحلي، صالح للتثبيت التجريبي على هاتف، وليس إصدارًا نهائيًا ولا موقّعًا للنشر.

## الفحص

```bash
BT="$ANDROID_HOME/build-tools/35.0.0"
APK=app/build/outputs/apk/debug/app-debug.apk
"$BT/aapt2" dump badging "$APK"       # الحزمة، الإصدار، min/target، الاسم
"$BT/aapt2" dump permissions "$APK"   # يجب أن يكون فارغًا: لا INTERNET ولا غيره
"$BT/apksigner" verify --verbose "$APK"
unzip -l "$APK"                       # وجود assets/index.html وcore.js
```

## ملاحظات بيئة الإثبات

في بيئة التطوير الأولى فشل `sdkmanager` (Java) في عبور بروكسي الشبكة
(`NoSuchElementException` أثناء `HttpURLConnection.doTunneling0`) بينما نجح
`curl`، فنُزّلت أرشيفات SDK نفسها من `dl.google.com` بـ`curl` وتُحقق من
بصمات SHA-1 المنشورة في `repository2-1.xml` الرسمي قبل فكها في مواضعها
القياسية (`sdk/platforms/android-35`، `sdk/build-tools/35.0.0`). على آلة
عادية أو في CI يعمل `sdkmanager "platforms;android-35" "build-tools;35.0.0"`
مباشرة، وهو ما يفعله `.github/workflows/android.yml`.

## ما أُثبت محليًا فعلًا

بيئة الإثبات الأولى لا تمنح Java أي وصول شبكي (فشل `sdkmanager` في نفق
البروكسي، وذاكرتها المتاحة أقل من حاجة Gradle daemon)، فلم يستطع Gradle
تنزيل Android Gradle Plugin هناك. لذلك بُني APK التصحيح المثبت بأدوات SDK
نفسها مباشرة، بلا شبكة:

```bash
export JAVA_HOME=/path/to/jdk-17 ANDROID_HOME=/path/to/android-sdk
tools/build_debug_apk.sh   # aapt2 -> javac -> d8 -> zipalign -> apksigner
```

المساران يجمّعان الـmanifest والموارد وJava والأصول نفسها بمستويات SDK
والإصدار نفسها. بناء Gradle الكامل (`./gradlew assembleDebug`) لم يُشغَّل
محليًا بعد؛ أول إثبات له يكون على آلة عادية أو في CI. ولم يُثبَّت التطبيق
على هاتف حقيقي بعد، فهو ليس نهائيًا.
