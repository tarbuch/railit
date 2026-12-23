import React from 'react';
import {
  Cpu,
  CloudFog,
  MapPinned,
  Radio,
  Search,
  Calendar,
  MapPin,
  BarChart3,
  HelpCircle,
  CheckCircle2,
  AlertTriangle,
  Clock
} from 'lucide-react';

const CAPABILITIES = [
  {
    icon: Cpu,
    title: 'Hybrid Physics + ML Engine',
    description:
      'Goes beyond static timetables by modeling cruising speed bounds, braking/acceleration losses, station-hierarchy dwell times, signal holds, and a 23-feature Random Forest model.'
  },
  {
    icon: CloudFog,
    title: 'Live Open-Meteo Weather',
    description:
      'Checks visibility, fog, rainfall, and wind speed along the train corridor and at the destination arrival hour, automatically adjusting speed caps and delay buffers.'
  },
  {
    icon: MapPinned,
    title: 'Track-Snapped Route Map',
    description:
      'Resolves coordinates across 8,997+ Indian Railways stations with distance-based interpolation so every stop and live train position maps accurately on Leaflet.'
  },
  {
    icon: Radio,
    title: 'Real-Time Insights & Explanations',
    description:
      'Streams live updates over WebSockets/SSE and explains why a train is delayed (Signal Queuing, Junction Congestion, Section Recovery, or Weather Advisory).'
  }
];

const HOW_TO_STEPS = [
  {
    step: '01',
    icon: Search,
    title: 'Search Any Train',
    text: 'Type a 5-digit Indian Railways train number (like 19015 or 19019) or train name. Railit resolves the train name and route right inside the search bar.'
  },
  {
    step: '02',
    icon: Calendar,
    title: 'Select Journey Date',
    text: 'Pick today for live tracking, a past date for historical observations, or a future date to inspect the scheduled timetable projection.'
  },
  {
    step: '03',
    icon: MapPin,
    title: 'Target Any Station',
    text: 'Use the Destination / Target dropdown in the ETA card or click Set Target in the Station ETAs table to forecast arrival at any intermediate stop.'
  },
  {
    step: '04',
    icon: BarChart3,
    title: 'Explore Maps & Analytics',
    text: 'Switch between Overview, Station ETAs, Live Route Map, and Journey Timeline—or click the Return card to jump to the paired return service.'
  }
];

export function LandingGuide({ onQuickTry }) {
  const sampleTrains = [
    { number: '19015', label: '19015 · Saurashtra Express' },
    { number: '19019', label: '19019 · Haridwar Express' },
    { number: '12919', label: '12919 · Malwa Express' },
    { number: '12951', label: '12951 · Mumbai Rajdhani' }
  ];

  return (
    <div className="landing-guide">
      {/* Quick Start Bar */}
      <section className="landing-quickstart-banner" aria-label="Quick Start">
        <div className="quickstart-copy">
          <span className="landing-eyebrow">ABOUT RAILIT · DYNAMIC TRAIN ETA PLATFORM</span>
          <h2 className="landing-section-title">
            Real-time arrival intelligence built for Indian Railways corridors
          </h2>
          <p className="landing-section-desc">
            Traditional railway apps add today&apos;s delay to a fixed timetable. Railit continuously recalculates expected arrival times using live GPS speed, station congestion, track geometry, weather hazards, and machine learning.
          </p>
        </div>
        {onQuickTry && (
          <div className="quickstart-examples">
            <span className="examples-label">Try a live train:</span>
            <div className="examples-pills">
              {sampleTrains.map((t) => (
                <button
                  key={t.number}
                  type="button"
                  className="example-train-btn"
                  onClick={() => onQuickTry(t.number)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Capabilities Grid */}
      <section aria-label="Platform Capabilities">
        <div className="landing-grid-4">
          {CAPABILITIES.map((item) => {
            const Icon = item.icon;
            return (
              <article key={item.title} className="landing-card">
                <div className="landing-card-icon">
                  <Icon size={18} />
                </div>
                <h3 className="landing-card-title">{item.title}</h3>
                <p className="landing-card-text">{item.description}</p>
              </article>
            );
          })}
        </div>
      </section>

      {/* How to Use / Help Guide */}
      <section className="landing-help-panel" aria-label="How to Use Railit">
        <div className="help-panel-header">
          <div>
            <span className="landing-eyebrow">QUICK HELP &amp; USER GUIDE</span>
            <h2 className="landing-section-title">How to use Railit in 4 simple steps</h2>
          </div>
          <span className="help-badge">
            <HelpCircle size={13} /> Click the Railit logo anytime to return here
          </span>
        </div>

        <div className="landing-steps-grid">
          {HOW_TO_STEPS.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.step} className="help-step-card">
                <div className="help-step-top">
                  <span className="help-step-num">{item.step}</span>
                  <Icon size={16} className="help-step-icon" />
                </div>
                <h3 className="help-step-title">{item.title}</h3>
                <p className="help-step-text">{item.text}</p>
              </div>
            );
          })}
        </div>

        {/* Status & Map Legend Help Strip */}
        <div className="help-legend-strip">
          <div className="help-legend-item">
            <CheckCircle2 size={14} className="legend-ok" />
            <span><strong>On Time / Early:</strong> Running at or ahead of schedule</span>
          </div>
          <div className="help-legend-item">
            <AlertTriangle size={14} className="legend-warn" />
            <span><strong>Delayed:</strong> Dynamic ETA factors dwell, signal holds &amp; weather</span>
          </div>
          <div className="help-legend-item">
            <Clock size={14} className="legend-info" />
            <span><strong>WS LIVE / API LIVE:</strong> Connected to Express Gateway, ML &amp; Supabase</span>
          </div>
        </div>
      </section>
    </div>
  );
}

export default LandingGuide;
