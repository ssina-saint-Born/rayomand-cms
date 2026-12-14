import { signJwt, verifyJwt } from "./jwt-keys";

export const DEFAULT_TTL = 180; // seconds

export async function jwtEncode(payload: Record<string, any>, ttl: number | null = null): Promise<string> {
    return signJwt(payload, ttl || DEFAULT_TTL);
}

export async function jwtDecode(token: string): Promise<Record<string, any>> {
    return verifyJwt(token);
}