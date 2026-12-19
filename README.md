# BENZ GYM Owner App — Zero-cost target

This package contains a mobile-responsive, owner-only gym management web app.

## Included
- Owner email/password sign-in (no public sign-up and no staff UI/accounts)
- Member profiles, plans and expiry dates
- Payments, outstanding dues, expenses and operational cash reports
- JSON export and restore
- Black-and-gold interface
- Firestore owner-only rules starter

## Important: deployment is not done
This is a source package. It has not been connected to your Google account, deployed, or tested against a real Firebase project. Do not enter live records until the security rules have been configured and tested.

## Zero-cost hosting path
1. Open https://console.firebase.google.com/ and create a **new separate Firebase project**. Do not select `benz-gym-management-web-4d570`.
2. Add a Web App and copy its web configuration.
3. In Authentication, enable Email/Password.
4. Add your owner account in Authentication > Users. Do not enable public sign-up.
5. Create Firestore Database.
6. In Firestore Rules, paste `firestore.rules`, replacing `OWNER_UID_HERE` with your owner's exact Authentication UID. Publish rules. If you have not created the owner account yet, do that first.
7. Configure this app with the web config. To run module imports locally, serve this folder using a static web server (e.g. `npx serve .` with Node.js installed).
8. Deploy to Hosting **from the new project only**. Install Firebase CLI and sign in, run `firebase use --add` only after confirming the new project ID, then `firebase deploy --only hosting`. Keep the existing live Hosting project untouched.

## Firebase config fields
The web app config includes `apiKey`, `authDomain`, `projectId`, and `appId`. These are web client config values, not service-account secrets. Never put private service-account keys in browser code.

## Security notes
- The supplied rules restrict all app collections to one exact Firebase Auth UID.
- If the owner UID is wrong or still the placeholder, reads/writes will be denied.
- Keep owner credentials private, use a strong unique password, and enable additional account protection where available.
- Do not add staff accounts. Even if one exists in Authentication, these rules deny it unless its UID is explicitly made the owner UID.
- App Check is recommended. Test access using the owner account and a different test account before adding real records.
- JSON backups contain personal and financial data; store them in a protected location.
- The UI uses per-document Firestore writes rather than deleting/replacing whole collections for normal saves. Restore is intentionally a bulk destructive operation and asks for confirmation.

## Costs
- Target: ₹0/month using Firebase eligible free quotas and the default Firebase Hosting domain.
- Optional custom domain, quota overages, paid support, and certain Google Cloud services may cost money. Free-tier availability/limits can change; review https://firebase.google.com/pricing.
- No domain has been purchased and no deployment has been performed.
