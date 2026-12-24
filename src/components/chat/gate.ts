/**
 * Lets one piece of work in at a time. Returns false if another one is still running. A disabled
 * button is not enough: React disables it on the next render, and two clicks can come before that.
 */
export function createGate() {
  let shut = false;
  return (work: () => Promise<unknown>): boolean => {
    if (shut) return false;
    shut = true;
    const open = () => { shut = false; };
    void work().then(open, open);
    return true;
  };
}
