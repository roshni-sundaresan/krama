/** How Krama proves who it is to a repository host: a bearer token (OAuth, GitHub App, GitHub token) or a basic-auth personal access token (Azure DevOps). */
export interface Cred { scheme: "basic" | "bearer"; token: string }
export type CredLike = Cred | string;
export const tokenOf = (c: CredLike) => (typeof c === "string" ? c : c.token);
export const schemeOf = (c: CredLike): "basic" | "bearer" => (typeof c === "string" ? "basic" : c.scheme);
