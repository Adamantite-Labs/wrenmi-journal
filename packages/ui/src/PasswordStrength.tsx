import { strengthOf } from './password-strength.js';

const STRENGTH_PHRASE = [
  'Easy to guess',
  'Could be guessed',
  'Hard to guess',
  'Very hard to guess',
  'Extremely hard to guess',
] as const;

export function PasswordStrength({ password }: { password: string }) {
  if (password === '') return null;

  const { score, label } = strengthOf(password);

  return (
    <div className="strength">
      <div className={`strength-bar s${String(score)}`} aria-hidden="true">
        {[0, 1, 2, 3, 4].map((step) => (
          <span key={step} className={step <= score ? 'on' : undefined} />
        ))}
      </div>

      <p className="strength-word" role="status">
        <span className={`strength-label s${String(score)}`}>{label}</span>
        <span className="strength-time">{STRENGTH_PHRASE[score]}</span>
      </p>
    </div>
  );
}
