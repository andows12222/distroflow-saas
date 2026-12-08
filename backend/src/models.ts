export interface User {
  id: string;
  username: string;
  passwordHash: string;
  role: "admin" | "driver";
  active: boolean;
}

export interface Product {
  id: string;
  name: string;
  sizeKg: number;
  price: number;
  active: boolean;
}

export interface Shop {
  id: string;
  name: string;
  address: string;
  route: string;
  active: boolean;
}

export interface Sale {
  id: string;
  shopId: string;
  productId: string;
  kgSold: number;
  totalPrice: number;
  date: string;
  driverId: string;
  routeSessionId: string;
}

export interface Payment {
  id: string;
  shopId: string;
  amount: number;
  paymentType: "full" | "partial" | "outstanding";
  date: string;
  driverId: string;
}

export interface ReturnEntry {
  id: string;
  shopId: string;
  productId: string;
  kgDiscarded: number;
  reason: string;
  date: string;
  driverId: string;
}

export interface Expense {
  id: string;
  type: string;
  amount: number;
  description: string;
  date: string;
  driverId: string;
}

export interface RouteSession {
  id: string;
  driverId: string;
  date: string;
  status: "open" | "closed";
}
