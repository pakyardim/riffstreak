import React, { useState } from 'react';
import { FormRow, GroupedSection, Switch } from '@riffstreak/ui-shared';
import { readCoachMuted, writeCoachMuted } from '../../practice/coach-quips';

/** The session report's "tough love" coach one-liner. */
export const CoachSettingsPanel: React.FC = () => {
  const [muted, setMuted] = useState(readCoachMuted);
  return (
    <GroupedSection id="settings-coach" title="Session Report">
      <FormRow
        label="Tough-love coach"
        description="A strict band teacher comments on your timing after each take. Rushing? Dragging? You will hear about it."
        control={
          <Switch
            label="Tough-love coach"
            checked={!muted}
            onChange={(on) => {
              writeCoachMuted(!on);
              setMuted(!on);
            }}
          />
        }
      />
    </GroupedSection>
  );
};
