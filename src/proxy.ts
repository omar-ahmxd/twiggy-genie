import { NextResponse, type NextRequest } from "next/server";

/**
 * A page starts streaming with status 200 before it knows who asks, so its own redirect needs JavaScript.
 * This one does not. It only looks for the cookie; the page still checks the session itself.
 */
export function proxy(request: NextRequest) {
  return request.cookies.get("twiggy_session")?.value ? NextResponse.next() : NextResponse.redirect(new URL("/login", request.url));
}

export const config = { matcher: "/profile" };
