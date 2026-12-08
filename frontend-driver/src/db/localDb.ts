import Dexie, { Table } from "dexie";

export interface Product {
  id?: number;
  remoteId?: string;
  name: string;
  size_kg: number;
  price_per_unit: number;
  is_active: boolean;
}

export interface Shop {
  id?: number;
  remoteId?: string;
  name: string;
  owner_name?: string;
  phone?: string;
  address?: string;
  route_order: number;
  is_active: boolean;
  session_active?: boolean;
  credit_limit?: number;
}

export interface Session {
  id?: number;
  remoteId?: string;
  session_date: string;
  status: "pending" | "active" | "paused" | "completed";
  notes?: string;
  createdAt: string;
  completedAt?: string;
  synced: boolean;
}

export interface Sale {
  id?: number;
  remoteId?: string;
  sessionId: number;
  shopId: number;
  productId: number;
  quantity: number;
  unit_price: number;
  sold_at: string;
  synced: boolean;
  localId?: string;
}

export interface Payment {
  id?: number;
  remoteId?: string;
  sessionId: number;
  shopId: number;
  amount: number;
  payment_type: "full" | "partial" | "outstanding";
  notes?: string;
  paid_at: string;
  synced: boolean;
  localId?: string;
}

export interface Return {
  id?: number;
  remoteId?: string;
  sessionId: number;
  shopId: number;
  productId: number;
  quantity: number;
  reason: "spoiled" | "returned" | "discarded";
  unit_price: number;
  returned_at: string;
  synced: boolean;
  localId?: string;
}

export interface Expense {
  id?: number;
  remoteId?: string;
  sessionId: number;
  category: "fuel" | "maintenance" | "food" | "other";
  amount: number;
  description?: string;
  spent_at: string;
  synced: boolean;
  localId?: string;
}

export interface SyncQueueItem {
  id?: number;
  tableName: string;
  operation: "insert" | "update" | "delete";
  payload: any;
  createdAt: string;
  attempts: number;
}

export interface TruckLoad {
  id?: number;
  remoteId?: string;
  session_id?: string;
  session_date: string;
  product_id: number;
  quantity_loaded: number;
  quantity_returned: number;
  notes?: string;
}

export class FlourMgmtDB extends Dexie {
  products!: Table<Product>;
  shops!: Table<Shop>;
  sessions!: Table<Session>;
  sales!: Table<Sale>;
  payments!: Table<Payment>;
  returns!: Table<Return>;
  expenses!: Table<Expense>;
  syncQueue!: Table<SyncQueueItem>;
  categories!: Table<any>;
  truckLoads!: Table<TruckLoad>;

  constructor() {
    super("FlourMgmtDB");
    this.version(1).stores({
      products:
        "++id, remoteId, name, is_active",
      shops: "++id, remoteId, name, route_order, is_active",
      sessions: "++id, remoteId, session_date, status",
      sales: "++id, remoteId, sessionId, shopId, productId, synced",
      payments: "++id, remoteId, sessionId, shopId, synced",
      returns: "++id, remoteId, sessionId, shopId, productId, synced",
      expenses: "++id, remoteId, sessionId, category, synced",
      syncQueue: "++id, tableName, createdAt, attempts",
    });
    this.version(2).stores({
      products:
        "++id, remoteId, name, is_active",
      shops: "++id, remoteId, name, route_order, is_active",
      sessions: "++id, remoteId, session_date, status",
      sales: "++id, remoteId, sessionId, shopId, productId, synced",
      payments: "++id, remoteId, sessionId, shopId, synced",
      returns: "++id, remoteId, sessionId, shopId, productId, synced",
      expenses: "++id, remoteId, sessionId, category, synced",
      syncQueue: "++id, tableName, createdAt, attempts",
      categories: "++id, remoteId, name, sort_order, is_active",
    });
    this.version(3).stores({
      products:
        "++id, remoteId, name, is_active",
      shops: "++id, remoteId, name, route_order, is_active",
      sessions: "++id, remoteId, session_date, status",
      sales: "++id, remoteId, sessionId, shopId, productId, synced",
      payments: "++id, remoteId, sessionId, shopId, synced",
      returns: "++id, remoteId, sessionId, shopId, productId, synced",
      expenses: "++id, remoteId, sessionId, category, synced",
      syncQueue: "++id, tableName, createdAt, attempts",
      categories: "++id, remoteId, name, sort_order, is_active",
      truckLoads: "++id, remoteId, session_id, session_date, product_id, [session_date+product_id]",
    });
    this.version(4).stores({
  products:
    "++id, remoteId, name, is_active",
  shops:
    "++id, remoteId, name, route_order, is_active",
  sessions:
    "++id, remoteId, session_date, status",
  sales:
    "++id, remoteId, sessionId, shopId, productId, synced",
  payments:
    "++id, remoteId, sessionId, shopId, synced",
  returns:
    "++id, remoteId, sessionId, shopId, productId, synced",
  expenses:
    "++id, remoteId, sessionId, category, synced",
  syncQueue:
    "++id, tableName, createdAt, attempts",
  categories:
    "++id, remoteId, name, sort_order, is_active",
  truckLoads:
    "++id, remoteId, session_id, session_date, product_id, [session_id+product_id], [session_date+product_id]",
});
  }
}

export const db = new FlourMgmtDB();

export default db;