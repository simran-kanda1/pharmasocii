import { auth } from "@/firebase";

/**
 * fetch() for the billing server: attaches the signed-in user's Firebase ID token
 * so the server can check who is making the request.
 */
export async function authedFetch(input: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers || {});
    const user = auth.currentUser;
    if (user) {
        const token = await user.getIdToken();
        headers.set("Authorization", `Bearer ${token}`);
    }
    return fetch(input, { ...init, headers });
}
