import { defineScope, readScope } from '@askrjs/askr';
import type { JSX } from '@askrjs/askr/jsx-runtime';

const Scope = defineScope<string | undefined>(undefined);

export type MotionScopeProps = { motion?: string; children?: unknown };

/** Carry the originating motion preference across portal boundaries. */
export function MotionScope({ motion, children }: MotionScopeProps) {
  const inherited = readScope(Scope);
  return <Scope value={motion ?? inherited}>{children as JSX.Element}</Scope>;
}

export function readMotion() {
  return readScope(Scope);
}
