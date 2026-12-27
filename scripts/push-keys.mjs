// Prints a new web push (VAPID) key pair for the production .env. Generate once and keep it:
// changing the keys signs everyone out of push until they turn notifications on again.
import webpush from "web-push";
const keys = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}\nVAPID_SUBJECT=mailto:support@schooldesk.app`);
