import React from 'react';
import { Sliders, Archive, Pause, Square, Globe } from 'lucide-react';
import { useI18n } from '../i18n';
import type { AppScreen } from '../types/memory';

interface TopBarProps {
  screen: AppScreen;
  stageLabel?: string;
  onOpenArchive?: () => void;
  onOpenLab: () => void;
  onRest: () => void;
  onQuit: () => void;
  onGoHome?: () => void;
  showArchiveLink?: boolean;
  subtleMode?: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  screen,
  stageLabel,
  onOpenArchive,
  onOpenLab,
  onRest,
  onQuit,
  onGoHome,
  showArchiveLink = false,
  subtleMode = false,
}) => {
  const { t, toggleLocale } = useI18n();

  return (
    <header
      className="topbar"
      style={{
        opacity: subtleMode ? 0.62 : 1,
        transition: 'opacity 0.5s ease',
      }}
    >
      <div className="topbar-left">
        <button
          type="button"
          className="text-link-btn brand-mark"
          onClick={onGoHome}
          title={t.app.brand}
          style={{ opacity: 1 }}
        >
          {t.app.brand}
        </button>

        {showArchiveLink && screen !== 'archive' && screen !== 'journey' && onOpenArchive && (
          <button type="button" className="glass-pill subtle" onClick={onOpenArchive}>
            <Archive size={13} />
            {t.workspace.backToArchive}
          </button>
        )}
      </div>

      <div className="topbar-right">
        {screen === 'workspace' || screen === 'journey' ? (
          <div className="safety-group">
            <button type="button" className="glass-pill subtle" onClick={onRest}>
              <Pause size={12} />
              {t.safety.rest}
            </button>
            <button type="button" className="glass-pill subtle" onClick={onQuit}>
              <Square size={11} />
              {t.safety.quit}
            </button>
          </div>
        ) : (
          <>
            <button type="button" className="glass-pill subtle" onClick={toggleLocale}>
              <Globe size={13} />
              {t.app.langToggle}
            </button>
            <button
              type="button"
              className="glass-pill subtle"
              onClick={onOpenLab}
              title="Ctrl+Shift+L"
            >
              <Sliders size={13} />
              {t.lab.button}
            </button>
          </>
        )}
      </div>
    </header>
  );
};
