# Android, iOS and desktop

First build the web app with your server address, so multiplayer works inside the native apps:

```
VITE_SERVER_URL=https://auction.example.com npm run build
```

Without it the apps still play single player offline, and multiplayer is switched off. Pushing to GitHub with the repository variable `SERVER_URL` set makes CI build every package below.

## Android (6.0 or newer)

Needs JDK 21 and the Android SDK.

```
cd apps/mobile && npm install
npm run android:debug       # android/app/build/outputs/apk/debug
npm run android:release     # APK and AAB
```

Create a signing key once, and keep it safe. Google Play needs the same key for every update.

```
keytool -genkey -v -keystore release.jks -alias auction -keyalg RSA -keysize 2048 -validity 10000
```

Set `ANDROID_KEYSTORE` (full path), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` before the release build. CI also needs the key as the secret `ANDROID_KEYSTORE_BASE64`. Raise `versionCode` in `android/app/build.gradle` for each release, then upload the AAB in Play Console.

If you already published an app with another ID, change `appId` in `capacitor.config.json` and `applicationId` in `build.gradle` to match before building.

## iOS

Needs a Mac with Xcode, CocoaPods and an Apple Developer account.

```
cd apps/mobile && npm install && npm run ios:open
```

Choose your team under Signing & Capabilities, then Product, Archive, Distribute App. That produces the `.ipa` or uploads to App Store Connect.

## Desktop

```
cd apps/desktop && npm install
npm run dist:win      # on Windows: .exe and .msi
npm run dist:mac      # on a Mac: .dmg
npm run dist:linux    # .AppImage
```

For signed builds set `CSC_LINK` and `CSC_KEY_PASSWORD`. For macOS notarisation also set `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. Unsigned installers run, but Windows and macOS show a warning.

## Before a store release

The app uses its own crests and icon and says it is unofficial. Franchise and tournament names are trademarks, so check store rules and get permission or legal advice before publishing under them.
