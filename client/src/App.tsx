import { Routes, Route } from "react-router-dom";
import { useSync } from "./sync/useSync.js";
import { useSessionExpiry } from "./api/auth.js";
import { useRegisterServiceWorker } from "./sw/useRegisterServiceWorker.js";
import { Layout } from "./components/Layout.js";
import { ProtectedRoute } from "./components/ProtectedRoute.js";
import { Home } from "./routes/Home.js";
import { Add } from "./routes/Add.js";
import { AddCategory } from "./routes/AddCategory.js";
import { Search } from "./routes/Search.js";
import { EntityDetail } from "./routes/EntityDetail.js";
import { PersonProfile } from "./routes/PersonProfile.js";
import { Gallery } from "./routes/Gallery.js";
import { Albums } from "./routes/Albums.js";
import { AlbumDetail } from "./routes/AlbumDetail.js";
import { Calendar } from "./routes/Calendar.js";
import { Login } from "./routes/Login.js";
import { Settings } from "./routes/Settings.js";
import { Watches } from "./routes/Watches.js";
import { WatchRate } from "./routes/WatchRate.js";
import { LIST_KINDS, LIST_KIND_CONFIG } from "@logger/shared";
import { ListsScreen } from "./routes/Lists.js";
import { ListPage } from "./routes/ListPage.js";

export function App() {
  useSync();
  useSessionExpiry();
  useRegisterServiceWorker();
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/*"
        element={
          <ProtectedRoute>
            <Layout>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/add" element={<Add />} />
                <Route path="/add/:category" element={<AddCategory />} />
                <Route path="/search" element={<Search />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/gallery" element={<Gallery />} />
                <Route path="/calendar" element={<Calendar />} />
                <Route path="/albums" element={<Albums />} />
                <Route path="/album/:id" element={<AlbumDetail />} />
                <Route path="/entity/:id" element={<EntityDetail />} />
                <Route path="/person/:id" element={<PersonProfile />} />
                {/* The Jellyfin inbox and its rate screen (online-only; see api/watches.ts). */}
                <Route path="/watches" element={<Watches />} />
                <Route path="/watches/:id" element={<WatchRate />} />
                {/* Each list kind at its own path: Shopping, To-do (LIST_KIND_CONFIG). */}
                {LIST_KINDS.flatMap((kind) => [
                  <Route
                    key={kind}
                    path={LIST_KIND_CONFIG[kind].path}
                    element={<ListsScreen kind={kind} />}
                  />,
                  <Route
                    key={`${kind}/:id`}
                    path={`${LIST_KIND_CONFIG[kind].path}/:id`}
                    element={<ListPage kind={kind} />}
                  />,
                ])}
              </Routes>
            </Layout>
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}
