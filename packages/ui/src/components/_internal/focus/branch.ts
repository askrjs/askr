/**
 * Content rendered outside its owner's DOM, such as a portaled hover card,
 * mapped to the element it belongs to. A trapped focus scope holding the owner
 * lets focus into the content.
 */
export const focusBranchOwners = new WeakMap<
  Element,
  () => HTMLElement | null
>();
