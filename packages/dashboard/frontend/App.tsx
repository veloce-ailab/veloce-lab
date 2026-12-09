import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  BrowserRouter,
  HashRouter,
  Route,
  Routes,
} from "react-router-dom";
import { ToastProvider } from "./components/ui/toast";
import { I18nProvider } from "@/lib/i18n";
import { ThemeProvider } from "./lib/theme";
import { DashboardSlot } from "@/lib/slots";
import { isDesktopTarget } from "@/lib/api";
import { frames as extensionFrames, routes as extensionRoutes, subscribeExtensions } from "./extension";
import { DashboardPluginLoader, type DashboardManifest } from "./plugin-loader";
import { Layout } from "./components/layout/Layout";
import { DesktopShell } from "./desktop/AppDesktop";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

function App() {
  const [, refreshExtensions] = useState(0);
  const [extensionError, setExtensionError] = useState<string>();
  const [extensionsReady, setExtensionsReady] = useState(false);
  const [translations, setTranslations] = useState<DashboardManifest["i18n"]>();
  // One bundle serves both targets, and only the preload bridge says which one
  // this page is: the desktop shell adds window chrome the browser cannot have.
  const isDesktop = isDesktopTarget();
  useEffect(
    () => subscribeExtensions(() => refreshExtensions((value) => value + 1)),
    [],
  );
  useEffect(() => {
    const loader = new DashboardPluginLoader();
    const controller = new AbortController();
    const { signal } = controller;
    let sequence = 0;
    let applied = 0;
    async function loadManifest(initial = false) {
      const request = ++sequence;
      try {
        const response = await fetch("/api/dashboard/manifest", { cache: "no-store", signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const nextManifest: DashboardManifest = await response.json();
        if (signal.aborted) return;
        if (request > applied) {
          applied = request;
          setTranslations(nextManifest.i18n);
        }
        if (initial) await loader.sync(nextManifest);
      } catch (error) {
        if (signal.aborted) return;
        console.error("Failed to load dashboard manifest", error);
        if (initial) setExtensionError(error instanceof Error ? error.message : String(error));
      } finally {
        if (initial && !signal.aborted) setExtensionsReady(true);
      }
    }
    const hot = import.meta.hot;
    const refreshTranslations = () => { void loadManifest(); };
    hot?.on("veloce:dashboard-manifest", refreshTranslations);
    hot?.on("vite:ws:connect", refreshTranslations);
    const initial = loadManifest(true);
    return () => {
      hot?.off("veloce:dashboard-manifest", refreshTranslations);
      hot?.off("vite:ws:connect", refreshTranslations);
      controller.abort();
      void initial.then(() => loader.dispose());
    };
  }, []);
  const registeredRoutes = extensionRoutes();
  const registeredFrames = extensionFrames();
  const rootFrame = registeredFrames.find((frame) => frame.id === "framework");
  return (
    <QueryClientProvider client={queryClient}>
      <>
        {extensionError ? <div role="alert" className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">无法加载插件界面：{extensionError}</div> : null}
        <ThemeProvider>
          <I18nProvider translations={translations}>
            <ToastProvider>
                <DashboardSlot name="app.before" />
                {isDesktop && extensionsReady && !rootFrame ? <DesktopShell /> : (() => {
                  const RouterComponent = isDesktop ? HashRouter : BrowserRouter;
                  return (
                  <RouterComponent>
                    {extensionsReady ? (
                      <Routes>
                        {rootFrame ? (
                          <>
                            {registeredRoutes
                              .filter((route) => route.shell === "owned")
                              .map((route) => {
                                const Component = route.component;
                                return <Route key={route.path} path={route.path} element={<Component />} />;
                              })}
                            <Route path="/*" element={<rootFrame.component />} />
                          </>
                        ) : (
                          <>
                            {registeredRoutes.map((route) => {
                              const Component = route.component;
                              return <Route key={route.path} path={route.path} element={route.shell === "owned" ? <Component /> : <Layout><Component /></Layout>} />;
                            })}
                            {registeredFrames.map((frame) => {
                              const Component = frame.component;
                              const path = `${frame.path.replace(/\/$/, "")}/*`;
                              return <Route key={frame.id} path={path} element={<Component />} />;
                            })}
                          </>
                        )}
                      </Routes>
                    ) : null}
                  </RouterComponent>
                  );
                })()}
                <DashboardSlot name="app.after" />
            </ToastProvider>
          </I18nProvider>
        </ThemeProvider>
      </>
    </QueryClientProvider>
  );
}

export default App;
