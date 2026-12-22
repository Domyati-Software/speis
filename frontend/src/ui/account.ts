/**
 * "b•••@gmail.com": enough of the signed-in address to tell two accounts apart, short of
 * showing the whole of it on a screen someone else may see.
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  const local = at === -1 ? email : email.slice(0, at);
  const domain = at === -1 ? "" : email.slice(at);
  const [first = ""] = Array.from(local);
  return `${first}•••${domain}`;
}
