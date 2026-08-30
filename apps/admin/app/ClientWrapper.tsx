"use client";

import dynamic from "next/dynamic";

const AdminPage = dynamic(() => import("./AdminPage"), {
  ssr: false,
  loading: () => <p style={{ padding: "2rem", textAlign: "center" }}>Loading Rukki Admin...</p>,
});

export default function ClientWrapper() {
  return <AdminPage />;
}
