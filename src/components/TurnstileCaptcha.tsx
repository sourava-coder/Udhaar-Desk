import React from 'react';
import { Turnstile } from '@marsidev/react-turnstile';

const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim() || '';

export const isTurnstileConfigured = Boolean(siteKey);

export const TurnstileCaptcha: React.FC<{
  onToken: (token: string | null) => void;
}> = ({ onToken }) => {
  if (!siteKey) return null;

  return (
    <div className="flex justify-center py-1">
      <Turnstile
        siteKey={siteKey}
        onSuccess={(token) => onToken(token)}
        onExpire={() => onToken(null)}
        onError={() => onToken(null)}
      />
    </div>
  );
};
