import type { Metadata } from "next";
import { HUB_MODULES, UNNC_CAMPUS_LINKS } from "@/lib/hub/registry";
import "./hub.css";

export const metadata: Metadata = {
  title: "SaliStudy · 公共工具箱",
  description: "面向 UNNC 学生的公开资料导航与实用工具，免登录即用。",
};

export default function UnncHubPage() {
  return (
    <div className="hub-shell">
      <header className="hub-header">
        <span className="hub-brand">
          <span className="hub-brand-mark" aria-hidden="true">
            S
          </span>
          <span>SaliStudy</span>
        </span>
        <nav className="hub-nav" aria-label="公开工具箱导航">
          <a className="hub-nav-link hub-nav-primary" href="/today">
            进入学习工作台
          </a>
        </nav>
      </header>

      <main className="hub-main">
        <section className="hub-hero" aria-labelledby="hub-title">
          <h1 id="hub-title">UNNC 资料与实用工具箱</h1>
          <p>
            校园入口免登录使用，不读取个人账号数据。学校网站将在新标签页打开。
          </p>
        </section>

        <section aria-labelledby="hub-links-title">
          <h2 id="hub-links-title" tabIndex={-1} className="hub-section-title">
            UNNC 常用入口导航
          </h2>
          <div className="hub-links-grid">
            {UNNC_CAMPUS_LINKS.map((item) => (
              <a
                key={item.url}
                className="hub-link-item"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className="hub-link-group">{item.group}</span>
                <span className="hub-link-label">{item.label}</span>
                <span className="hub-link-note">{item.note}</span>
              </a>
            ))}
          </div>
        </section>
        <details className="hub-plans">
          <summary className="hub-section-title">规划中的工具</summary>
          <div className="hub-grid">
            {HUB_MODULES.filter((mod) => mod.status === "planned").map(
              (mod) => (
                <article key={mod.slug} className="hub-card">
                  <div className="hub-card-top">
                    <h3>{mod.title}</h3>
                    <span className="hub-badge hub-badge-planned">规划中</span>
                  </div>
                  <p>{mod.summary}</p>
                </article>
              ),
            )}
          </div>
        </details>
      </main>

      <footer className="hub-footer">
        SaliStudy 公共工具箱 · 免登录使用 · 个人课程与 AI 练习请登录学习工作台。
      </footer>
    </div>
  );
}
