import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatConversationUpdatedAt, nextConversationUpdateAt } from '../../utils/conversations';

/** Inline text. Only the mounted label updates when its displayed unit changes. */
export function ConversationTimestamp({ timestamp }: { timestamp: number }) {
  const { t, i18n: { language } } = useTranslation();
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const next = nextConversationUpdateAt(timestamp, now);
    if (next === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [now, timestamp]);

  return formatConversationUpdatedAt(timestamp, t, language, now);
}
