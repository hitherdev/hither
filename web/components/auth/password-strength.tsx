import { evaluatePasswordStrength } from "@better-auth-ui/core";

import { accountPasswordMinLength } from "@/lib/auth-schema";

const strengthLevels = {
  tooShort: { label: "Too short", color: "bg-destructive" },
  weak: { label: "Weak", color: "bg-(--mark-accent)" },
  fair: { label: "Fair", color: "bg-primary/60" },
  good: { label: "Good", color: "bg-primary" },
  strong: { label: "Strong", color: "bg-(--ok)" },
};

export function PasswordStrength({ password }: { password: string }) {
  const { score, level } = evaluatePasswordStrength(password, {
    minLength: accountPasswordMinLength,
  });

  if (level === "empty") {
    return null;
  }
  const displayLevel =
    password.length < accountPasswordMinLength ? "tooShort" : level;
  const { label, color } = strengthLevels[displayLevel];

  return (
    <div className="grid gap-1.5">
      <div aria-hidden="true" className="flex gap-1">
        {[1, 2, 3, 4].map((segment) => (
          <span
            key={segment}
            className={`h-1 flex-1 rounded-full ${segment <= score ? color : "bg-border"}`}
          />
        ))}
      </div>
      <p role="status" className="text-muted-foreground text-xs">
        Password strength: {label}
      </p>
    </div>
  );
}
