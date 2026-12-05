import { Dither } from "./brand";
import { ConnectionShell } from "./connection-setup";
import { SignIn } from "./sign-in";

type SignInOptions = Parameters<typeof SignIn>[0];

function SignInPanel(props: SignInOptions) {
  return (
    <section className="grid grid-cols-2 items-stretch gap-12 pt-10 max-[820px]:grid-cols-1 max-[820px]:pt-2">
      <div className="bg-card shadow-card rounded-[20px] border p-9 max-[820px]:p-6">
        <SignIn {...props} />
      </div>
      <div className="relative min-h-[560px] overflow-hidden rounded-[24px] bg-[var(--art-bg)] max-[820px]:-order-1 max-[820px]:min-h-[180px]">
        <Dither art="auth-grass" className="absolute inset-0" />
      </div>
    </section>
  );
}

export function AccountSignIn(props: SignInOptions) {
  return (
    <ConnectionShell wide>
      <SignInPanel {...props} />
    </ConnectionShell>
  );
}
