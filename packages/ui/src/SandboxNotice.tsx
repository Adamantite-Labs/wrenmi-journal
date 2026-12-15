import { Callout } from './Callout.js';
import { useHostFacts } from './host-state.js';
import { T } from './terms.js';

export function SandboxNotice() {
  const facts = useHostFacts();
  if (facts?.sandboxOff !== true) return null;
  return (
    <div className="door-sandbox">
      <Callout
        tone="warn"
        title="One layer of protection is off"
        aside={
          facts.platform === 'linux'
            ? 'An administrator can allow it with an AppArmor profile. The guide has the steps, under Linux.'
            : undefined
        }
      >
        {`${T.App} is running without Chromium's sandbox, which helps contain a harmful file, such as a PDF, if you open one. Encryption is not affected.`}
      </Callout>
    </div>
  );
}
