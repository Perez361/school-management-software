# The parents' app (apps/mobile)

One Expo app for Android and iPhone (D17). Parents sign in with their phone number and a code
sent by SMS (Arkesel, D16), then see each child's records, attendance, published results and
report cards, fees (and pay them through Paystack), and notices from the school.

## Try it on your phone (Expo Go)

1. Install **Expo Go** from the Play Store or App Store.
2. On the computer:
   ```powershell
   pnpm --filter @sms/mobile start
   ```
3. Scan the QR code with Expo Go (Android) or the Camera app (iPhone). The phone and computer must
   be on the same Wi-Fi.

By default the app talks to the live API (`https://sms-api-bidh.onrender.com`). To use your local
API instead, start it (`pnpm --filter @sms/api dev`) and set its address for the app, using the
computer's Wi-Fi address (not `localhost`), e.g.:

```powershell
$env:EXPO_PUBLIC_API_URL="http://192.168.0.4:4000"; pnpm --filter @sms/mobile start
```

Signing in needs a phone number that a school has on a parent record. Without an Arkesel key,
the API writes the code to its log instead of texting it (never in production).

**Push notifications do not work in Expo Go on Android** (Expo removed it in SDK 53). Everything
else does. Push needs a development build (below).

## Development and store builds (EAS)

Builds are made by Expo's EAS service (free tier available):

```powershell
npm install -g eas-cli
eas login
cd apps/mobile
eas init            # links the app to your Expo account (adds the projectId push needs)
eas build --profile development --platform android
```

Store builds need a **Google Play developer account** (Android) and an **Apple developer account**
(iPhone), then `eas build --platform all` and `eas submit`.

## Before publishing

- **Name and identifiers (D5):** the app is called "School Parents" with the identifier
  `com.schoolplatform.parents` and link scheme `schoolparents` until you choose the product name.
  The identifier can't be changed once the app is in the stores. The scheme must match
  `PARENT_APP_SCHEME` in `apps/api/src/routes/fee-payments.ts`.
- **Icons and splash screen:** replace the Expo placeholders in `apps/mobile/assets`.
- **Arkesel:** an API key and an approved sender ID on Render (`SMS_API_KEY`, `SMS_SENDER_ID`).
