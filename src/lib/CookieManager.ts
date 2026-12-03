/**
 * CookieManager Utility
 * Lightweight helper to manage browser cookies without external dependencies.
 */

const getSecureCookieFlag = (): string => {
  if (typeof window !== 'undefined' && window.location?.protocol === 'https:') {
    return ';Secure';
  }
  return '';
};

export const Cookies = {
  /**
   * Set a cookie
   * @param name Cookie name
   * @param value Cookie value
   * @param days Expiry in days (defaults to 30)
   */
  set(name: string, value: string, days: number = 30) {
    if (typeof document === 'undefined') return;
    const expires = new Date();
    expires.setTime(expires.getTime() + days * 24 * 60 * 60 * 1000);
    const cookieValue = `${name}=${encodeURIComponent(value)};expires=${expires.toUTCString()};path=/;SameSite=Lax${getSecureCookieFlag()}`;
    document.cookie = cookieValue;
  },

  /**
   * Get a cookie value
   * @param name Cookie name
   * @returns value or null
   */
  get(name: string): string | null {
    if (typeof document === 'undefined') return null;
    const nameEQ = name + "=";
    const ca = document.cookie.split(';');
    for (let i = 0; i < ca.length; i++) {
      let c = ca[i];
      while (c.charAt(0) === ' ') c = c.substring(1, c.length);
      if (c.indexOf(nameEQ) === 0) {
        try {
          return decodeURIComponent(c.substring(nameEQ.length, c.length));
        } catch {
          return null;
        }
      }
    }
    return null;
  },

  /**
   * Remove a cookie
   * @param name Cookie name
   */
  remove(name: string) {
    if (typeof document === 'undefined') return;
    document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;Max-Age=-99999999;path=/;SameSite=Lax${getSecureCookieFlag()}`;
  }
};
