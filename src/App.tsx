import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { DataProvider } from "@/context/DataContext";
import ProtectedRoute from "@/components/ProtectedRoute";
import Layout from "@/components/Layout";
import Login from "@/pages/Login";
import Dashboard from "@/pages/Dashboard";
import SalesUnits from "@/pages/SalesUnits";
import Personnel from "@/pages/Personnel";
import Products from "@/pages/Products";
import SalesRecords from "@/pages/SalesRecords";
import ActivityCost from "@/pages/ActivityCost";
import CostManagement from "@/pages/CostManagement";
import ProfitAnalysis from "@/pages/ProfitAnalysis";
import BusinessAnalysis from "@/pages/BusinessAnalysis";
import SalesBattleReport from "@/pages/SalesBattleReport";
import UserManagement from "@/pages/UserManagement";
import ProductSettlement from "@/pages/ProductSettlement";
import ProductCommissionOverview from "@/pages/ProductCommissionOverview";
import ProductSettlementSales from "@/pages/ProductSettlement/ProductSettlementSales";
import HrManagement from "@/pages/HrManagement";
import FinanceNotice from "@/pages/FinanceNotice";
import Payroll from "@/pages/Payroll";
import PayrollCommissionDetail from "@/pages/PayrollCommissionDetail";
import WarzoneComplaints from "@/pages/WarzoneComplaints";
import { usePermissions } from "@/hooks/usePermissions";
import type { ReactNode } from "react";

function UsersManageRoute({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  const canManage =
    user.role === "superadmin" ||
    Boolean(user.permissions?.users?.edit || user.permissions?.users?.view);
  if (!canManage) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function HrManageRoute({ children }: { children: ReactNode }) {
  const { canViewHr, isSuperadmin } = usePermissions();
  if (!isSuperadmin && !canViewHr) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function ProductSettlementRoute({ children }: { children: ReactNode }) {
  const { canView, isSuperadmin } = usePermissions();
  if (!isSuperadmin && !canView("product_settlement")) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

function WarzoneComplaintsRoute({ children }: { children: ReactNode }) {
  const { canView } = usePermissions();
  // 战区投诉：无勾选即不可见（超管也不例外）
  if (!canView("warzone_complaints")) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <DataProvider>
        <BrowserRouter
          basename={(import.meta.env.BASE_URL || "/").replace(/\/$/, "") || undefined}
        >
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route
              path="/"
              element={
                <ProtectedRoute>
                  <Layout />
                </ProtectedRoute>
              }
            >
              <Route index element={<Dashboard />} />
              <Route path="business-analysis" element={<BusinessAnalysis />} />
              <Route path="sales-units" element={<SalesUnits />} />
              <Route path="personnel" element={<Personnel />} />
              <Route
                path="hr-management"
                element={
                  <HrManageRoute>
                    <HrManagement />
                  </HrManageRoute>
                }
              />
              <Route path="products" element={<Products />} />
              <Route path="sales-records" element={<SalesRecords />} />
              <Route path="activity-cost" element={<ActivityCost />} />
              <Route path="cost-management" element={<CostManagement />} />
              <Route path="finance-notice" element={<FinanceNotice />} />
              <Route path="payroll" element={<Payroll />} />
              <Route path="payroll/commission-detail" element={<PayrollCommissionDetail />} />
              <Route path="profit-analysis" element={<ProfitAnalysis />} />
              <Route path="sales-battle-report" element={<SalesBattleReport />} />
              <Route
                path="warzone-complaints"
                element={
                  <WarzoneComplaintsRoute>
                    <WarzoneComplaints />
                  </WarzoneComplaintsRoute>
                }
              />
              <Route
                path="product-settlement"
                element={
                  <ProductSettlementRoute>
                    <ProductSettlement />
                  </ProductSettlementRoute>
                }
              />
              <Route
                path="product-settlement/settlement"
                element={
                  <ProductSettlementRoute>
                    <ProductSettlementSales />
                  </ProductSettlementRoute>
                }
              />
              <Route
                path="product-settlement/commission-overview"
                element={
                  <ProductSettlementRoute>
                    <ProductCommissionOverview />
                  </ProductSettlementRoute>
                }
              />
                  <Route
                path="users"
                element={
                  <UsersManageRoute>
                    <UserManagement />
                  </UsersManageRoute>
                }
              />
            </Route>
          </Routes>
        </BrowserRouter>
      </DataProvider>
    </AuthProvider>
  );
}
