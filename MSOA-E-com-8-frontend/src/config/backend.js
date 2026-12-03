const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || "http://localhost:8080";

const BACKEND_MODE = {
  AUTH: "rest",
  CATALOG: "rest",
  INVENTORY: "rest",
  ORDERS: "rest",
  PAYMENTS: "rest",
  SHIPPING: "rest",
};

const API_URLS = {
  AUTH: GATEWAY_URL,
  CATALOG: GATEWAY_URL,
  INVENTORY: GATEWAY_URL,
  ORDERS: GATEWAY_URL,
  PAYMENTS: GATEWAY_URL,
  SHIPPING: GATEWAY_URL,
};

export { BACKEND_MODE, API_URLS };