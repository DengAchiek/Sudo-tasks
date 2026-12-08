import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowUpRight, Menu, X } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { BrandMark } from "./Brand";

export function PublicHeader() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const onLandingPage = pathname === "/";
  const onReportPage = pathname === "/reports";
  const sectionLink = (section: string) => onLandingPage ? `#${section}` : `/#${section}`;
  const closeMenu = () => setMenuOpen(false);

  return <header className="lp-header">
    <div className="lp-header-inner">
      <Link className="lp-brand" to="/" aria-label="RoadLens home" onClick={closeMenu}>
        <BrandMark />
        <span><strong>RoadLens</strong><small>VICTORIA ROAD SAFETY</small></span>
      </Link>
      <nav className={`lp-nav ${menuOpen ? "lp-nav-open" : ""}`} aria-label="Main navigation">
        <Link to={sectionLink("about")} onClick={closeMenu}>About</Link>
        <Link to={sectionLink("insights")} onClick={closeMenu}>Insights</Link>
        <Link className="lp-report-nav" to="/reports" aria-current={onReportPage ? "page" : undefined} onClick={closeMenu}>Report a crash</Link>
        <Link className="lp-mobile-map" to={sectionLink("map")} onClick={closeMenu}>Explore Map <ArrowUpRight size={14} /></Link>
      </nav>
      <div className="lp-header-actions">
        <Link className="lp-signin" to={user ? "/analytics" : "/login"}>{user ? "Dashboard" : "Sign in"}</Link>
        <Link className="lp-header-cta" to={sectionLink("map")} onClick={closeMenu}>Explore Map <ArrowUpRight size={15} /></Link>
        <button className="lp-menu-button" type="button" aria-label={menuOpen ? "Close navigation" : "Open navigation"} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
          {menuOpen ? <X size={19} /> : <Menu size={19} />}
        </button>
      </div>
    </div>
  </header>;
}
