import { HashRouter, Route, Routes, Navigate, useLocation } from "react-router-dom";
import { useEffect } from "react";
import { Layout } from "./components/Layout";
import { AgentAccess } from "./pages/AgentAccess";
import { ExposureProfiler } from "./pages/ExposureProfiler";
import { Home } from "./pages/Home";
import { HedgeBuilder } from "./pages/HedgeBuilder";
import { LadderMarkets } from "./pages/LadderMarkets";
import { PerpLens } from "./pages/PerpLens";
import { Portfolio } from "./pages/Portfolio";
import { UnderwriterDesk } from "./pages/UnderwriterDesk";
import { SettlementCourt } from "./pages/SettlementCourt";
import { WalletProviders } from "./wallet/providers";

function ScrollTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

/** Hash routing keeps deep links working on GitHub Pages without server rewrites. */
export function App() {
  return (
    <WalletProviders>
      <HashRouter>
        <ScrollTop />
        <Layout>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/exposure" element={<ExposureProfiler />} />
            <Route path="/hedge" element={<HedgeBuilder />} />
            <Route path="/markets" element={<LadderMarkets />} />
            <Route path="/court" element={<SettlementCourt />} />
            <Route path="/perp" element={<PerpLens />} />
            <Route path="/underwrite" element={<UnderwriterDesk />} />
            <Route path="/agents" element={<AgentAccess />} />
            <Route path="/portfolio" element={<Portfolio />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Layout>
      </HashRouter>
    </WalletProviders>
  );
}
