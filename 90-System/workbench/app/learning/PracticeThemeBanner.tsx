"use client";
import {
  Sparkles,
  RotateCcw,
  Brain,
  MessageCircleQuestion,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { Badge } from "../../components/ui/badge";
import type { PracticeThemeInfo } from "../../lib/learning/practice-theme";
import "./practice-theme-banner.css";

const themeIcons = {
  initial: Sparkles,
  review: RotateCcw,
  recall: Brain,
  drill: MessageCircleQuestion,
};

export function PracticeThemeBanner({
  theme,
  compact = false,
}: {
  theme: PracticeThemeInfo;
  compact?: boolean;
}) {
  const IconComponent = themeIcons[theme.key] || Brain;

  return (
    <div
      className={`practice-theme-banner practice-theme-${theme.key}${compact ? " is-compact" : ""}`}
      role="region"
      aria-label={`${theme.title}模式信息`}
    >
      <div className="practice-theme-icon-box">
        <ControlIcon icon={IconComponent} />
      </div>
      <div className="practice-theme-content">
        <div className="practice-theme-header">
          <Badge
            variant={theme.badgeVariant}
            className={`practice-theme-badge practice-theme-badge-${theme.key}`}
          >
            {theme.badge}
          </Badge>
          <span className="practice-theme-kicker">{theme.kicker}</span>
        </div>
        <p className="practice-theme-description">{theme.description}</p>
      </div>
    </div>
  );
}
