import React from 'react';
import analytics from '../services/analytics';
import { playStoreLink } from '../config/app';

/** Official "Get it on Google Play" badge linking to the app listing (referrer tagged by placement). */
const PlayStoreBadge = ({ placement, className = 'h-10' }) => (
  <a
    href={playStoreLink(placement)}
    target="_blank"
    rel="noopener noreferrer"
    onClick={() => analytics.trackEvent('app_download_click', { placement })}
    className="inline-block shrink-0"
  >
    <img
      src="/google-play-badge.webp"
      alt="Get it on Google Play"
      width="402"
      height="120"
      className={`w-auto ${className}`}
    />
  </a>
);

export default PlayStoreBadge;
