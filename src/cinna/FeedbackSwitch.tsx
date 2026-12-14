import { useState } from "react";
import { setSound, soundEnabled } from "./feedback";

export function FeedbackSwitch() {
  const [enabled, setEnabled] = useState(soundEnabled);
  return (
    <button
      type="button"
      className="cn-audio"
      role="switch"
      aria-label="交互音效"
      aria-checked={enabled}
      onClick={() => {
        setSound(!enabled);
        setEnabled(!enabled);
      }}
    />
  );
}
