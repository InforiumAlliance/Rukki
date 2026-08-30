import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

let cached: Firestore | null = null;

export function getDb(): Firestore | null {
  if (cached) return cached;
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) return null;

  let app: App;
  const existing = getApps().find((a) => a.name === "rukki");
  if (existing) {
    app = existing;
  } else {
    const saPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    app = saPath
      ? initializeApp({ credential: cert(saPath), projectId }, "rukki")
      : initializeApp({ projectId }, "rukki");
  }
  cached = getFirestore(app);
  return cached;
}
