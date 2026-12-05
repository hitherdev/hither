import { consentLabel } from "../../src/shared/consent-label";

export function RequesterName({ name }: { name: string }) {
  return <bdi>{consentLabel(name)}</bdi>;
}
