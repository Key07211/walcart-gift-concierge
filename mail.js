// Addresses on the domains set aside for examples (RFC 2606 and RFC 6761): no mailbox exists there, so nothing is sent.
const RESERVED = ["example.com", "example.org", "example.net"];
const RESERVED_ENDINGS = [".example", ".test", ".invalid"];

/** True for an address such as jordan.ellis@example.com, or one at a name ending in .example, .test or .invalid. */
export function isExampleAddress(address) {
  const domain = /@([^@\s]+)$/.exec(String(address ?? "").trim())?.[1]?.toLowerCase().replace(/\.$/, "");
  if (!domain) return false;
  return RESERVED.some(d => domain === d || domain.endsWith(`.${d}`)) || RESERVED_ENDINGS.some(end => domain.endsWith(end));
}
