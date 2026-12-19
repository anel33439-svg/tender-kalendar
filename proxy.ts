export { protectRequest as proxy } from "@/lib/auth";

export const config = {
  matcher: ["/((?!login(?:/|$)|api/auth(?:/|$)|api/health$|_next/|favicon\\.ico$).*)"],
};
