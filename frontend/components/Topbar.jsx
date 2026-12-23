import React, { useState, useEffect } from 'react';
import { RefreshCw, Train, Clock } from 'lucide-react';

export function Topbar({
  isWebSocketConnected,
  isBackendOnline,
  lastRefreshed,
  onRefresh,
  loading,
  activeTab,
  onTabChange,
  hasTrainData,
  stationsCount = 0,
  onHome
}) {
  const [time, setTime] = useState(
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  );

  const isConnected = Boolean(
    isWebSocketConnected ||
    (typeof isBackendOnline === 'object' ? (isBackendOnline?.isOnline || isBackendOnline?.isConnected) : isBackendOnline)
  );

  useEffect(() => {
    const timer = setInterval(() => {
      setTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const navItems = [
    { key: 'overview', label: 'Overview' },
    { key: 'stations', label: 'Station ETAs' },
    { key: 'map', label: 'Live Route Map' },
    { key: 'timeline', label: 'Journey Timeline' }
  ];

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a
          href="#top"
          className="brand"
          aria-label="Railit Live Train Intelligence Home"
          onClick={(e) => {
            if (onHome) {
              e.preventDefault();
              onHome();
            }
          }}
        >
          <div className="brand-mark">
            <Train size={18} strokeWidth={2.4} />
          </div>
          <div className="brand-text">
            <span className="brand-title">Railit</span>
            <span className="brand-tag">LIVE TRAIN INTELLIGENCE</span>
          </div>
        </a>

        {hasTrainData && onTabChange && (
          <nav className="topbar-nav" aria-label="Primary Navigation">
            {navItems.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`topbar-nav-link ${activeTab === item.key ? 'active' : ''}`}
                onClick={() => onTabChange(item.key)}
              >
                <span>{item.label}</span>
                {item.key === 'stations' && stationsCount > 0 && (
                  <span className="topbar-nav-badge">{stationsCount}</span>
                )}
              </button>
            ))}
          </nav>
        )}

        <div className="topbar-right">
          {/* Connection status badge */}
          <div
            className={`connection-pill ${isWebSocketConnected ? 'live' : isConnected ? 'connected' : 'offline'}`}
            title={
              isWebSocketConnected
                ? 'WebSocket live stream active'
                : isConnected
                ? 'Express & Python ML API connected'
                : 'Local / demo mode'
            }
          >
            <span className="pulse-indicator" />
            <span className="connection-text">
              {isWebSocketConnected
                ? 'WS LIVE'
                : isConnected
                ? 'API LIVE'
                : 'OFFLINE'}
            </span>
          </div>

          {/* Local Clock */}
          <div className="system-time" title="Current Local Time">
            <Clock size={13} className="clock-icon" />
            <span className="time-val">{time}</span>
          </div>

          {/* Refresh Button */}
          {onRefresh && (
            <button
              type="button"
              className={`refresh-button ${loading ? 'spinning' : ''}`}
              onClick={onRefresh}
              disabled={loading}
              title="Refresh live train observations"
              aria-label="Refresh train data"
            >
              <RefreshCw size={15} />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

export default Topbar;
