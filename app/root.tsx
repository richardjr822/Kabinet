import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import type { ReactNode } from "react";
import type { Route } from "./+types/root";
import geist from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist/wght-italic.css";
import "@fontsource-variable/geist-mono";
import "./workspace.css";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
        <link rel="preload" href={geist} as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="icon" href="/kabinet-pip-64.png" type="image/png" sizes="64x64" />
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
        <link rel="apple-touch-icon" href="/kabinet-pip-192.png" sizes="192x192" />
        <title>Kabinet</title>
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const missing = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main className="shell">
      <h1>{missing ? "Page not found" : "Workspace unavailable"}</h1>
      <a href="/">Open your workspace</a>
    </main>
  );
}
