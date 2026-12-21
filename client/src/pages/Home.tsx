import { useEffect, useState } from "react";
import { getHealth } from "../api/health";

export function Home() {
  const [status, setStatus] = useState("Checking…");

  useEffect(() => {
    const controller = new AbortController();
    getHealth(controller.signal)
      .then(health => setStatus(health.status))
      .catch(() => {
        if (!controller.signal.aborted) setStatus("Unavailable");
      });
    return () => controller.abort();
  }, []);

  return (
    <main>
      <h1>Mail Risk Intelligence</h1>
      <p role="status">API status: {status}</p>
    </main>
  );
}
