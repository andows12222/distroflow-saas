// Legacy SQLite API compatibility helper. Production driver workflows use
// Supabase directly; keep this dependency-free so the driver build cannot be
// broken by the retired localhost API client.
const api = {
  async request(path: string, init: RequestInit = {}) {
    const response = await fetch(`http://localhost:4000/api${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers || {}) },
    });
    if (!response.ok) throw new Error(`Legacy API request failed: ${response.status}`);
    return response.json();
  },
};

export function getDriverToken() {
  return localStorage.getItem("driverToken");
}

export function authHeader() {
  const token = getDriverToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export default api;
