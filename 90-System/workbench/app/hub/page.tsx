import type { Metadata } from "next";
import { HUB_MODULES, UNNC_CAMPUS_LINKS } from "@/lib/hub/registry";
import "./hub.css";

export const metadata: Metadata = {
  title: "UNNC 工具箱 · UNNCStudy",
  description: "面向 UNNC 学生的公开资料导航与轻量实用小模块，免登录即用。",
};

export default function UnncHubPage() {
  return (
    <div className="hub-shell">
      <header className="hub-header">
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- crosses public/authenticated Worker boundary */}
        <a className="hub-brand" href="/">
          <span className="hub-brand-mark" aria-hidden="true">
            U
          </span>
          <span>UNNCStudy</span>
        </a>
        <nav className="hub-nav" aria-label="公开工具箱导航">
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- crosses public/authenticated Worker boundary */}
          <a className="hub-nav-link" href="/">
            首页
          </a>
          <a className="hub-nav-link hub-nav-primary" href="/today">
            进入学习工作台
          </a>
        </nav>
      </header>

      <main className="hub-main">
        <section className="hub-hero" aria-labelledby="hub-title">
          <h1 id="hub-title">UNNC 资料与实用工具箱</h1>
          <p>
            这里的公共资料与轻量工具对所有同学免登录开放，不读取任何个人账号数据。需要管理课件、任务与主动回忆练习时，可随时进入个人学习工作台。
          </p>
        </section>

        <section aria-labelledby="hub-modules-title">
          <h2 id="hub-modules-title" className="hub-section-title">
            小模块目录
          </h2>
          <div className="hub-grid">
            {HUB_MODULES.map((mod) => (
              <article key={mod.slug} className="hub-card">
                <div className="hub-card-top">
                  <h3>{mod.title}</h3>
                  <span
                    className={
                      mod.status === "live"
                        ? "hub-badge"
                        : "hub-badge hub-badge-planned"
                    }
                  >
                    {mod.status === "live" ? "可用" : "规划中"}
                  </span>
                </div>
                <p>{mod.summary}</p>
                {mod.status === "live" && mod.slug === "campus-links" && (
                  <a className="hub-jump" href="#hub-links-title">
                    查看常用入口 <span aria-hidden="true">↓</span>
                  </a>
                )}
              </article>
            ))}
          </div>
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
      </main>

      <footer className="hub-footer">
        UNNCStudy 公开层 · 零账号数据读取 · 个人课程与 AI 练习请登录工作台使用。
      </footer>
    </div>
  );
}
