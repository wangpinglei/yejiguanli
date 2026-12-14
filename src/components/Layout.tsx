import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, Outlet } from "react-router-dom";
import {
  LayoutDashboard,
  Building2,
  Users,
  ShoppingCart,
  Wallet,
  TrendingUp,
  LogOut,
  Menu,
  ChevronDown,
  BarChart3,
  LineChart,
  ShieldCheck,
  Bell,
  CheckCheck,
  Swords,
  Scale,
  IdCard,
  Megaphone,
  Calculator,
  Tags,
} from "lucide-react";
import { useAuth, ROLE_LABELS } from "@/context/AuthContext";
import { useData } from "@/context/DataContext";
import { usePermissions } from "@/hooks/usePermissions";
import { MODULE_DEFS, type ModuleKey } from "@/config/modules";
import { hrProfilesApi } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";

interface NavItem {
  path: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  moduleKey: ModuleKey;
}

interface NavGroup {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  children: NavItem[];
}

type NavEntry =
  | { type: "item"; item: NavItem }
  | { type: "group"; group: NavGroup };

const hrNavChildren: NavItem[] = [
  { path: "/personnel", label: "人员管理", icon: Users, moduleKey: "personnel" },
  { path: "/hr-management", label: "人事档案", icon: IdCard, moduleKey: "hr_management" },
  { path: "/payroll", label: "工资核算", icon: Calculator, moduleKey: "payroll" },
];

const warehouseNavChildren: NavItem[] = [
  { path: "/sales-units", label: "销售单位", icon: Building2, moduleKey: "sales_units" },
  { path: "/sales-records", label: "销售记录", icon: ShoppingCart, moduleKey: "sales_records" },
  { path: "/activity-cost", label: "活动成本", icon: Tags, moduleKey: "activity_cost" },
  { path: "/sales-battle-report", label: "单位战报", icon: Swords, moduleKey: "sales_battle_report" },
];

const warzoneNavChildren: NavItem[] = [
  { path: "/warzone-complaints", label: "战区投诉", icon: Megaphone, moduleKey: "warzone_complaints" },
];

const unitProfitNavChildren: NavItem[] = [
  { path: "/business-analysis", label: "经营分析", icon: LineChart, moduleKey: "business_analysis" },
  { path: "/cost-management", label: "成本与收入录入", icon: Wallet, moduleKey: "cost_management" },
  { path: "/profit-analysis", label: "盈亏分析", icon: TrendingUp, moduleKey: "profit_analysis" },
];

const navEntries: NavEntry[] = [
  { type: "item", item: { path: "/", label: "数据看板", icon: LayoutDashboard, moduleKey: "dashboard" } },
  {
    type: "group",
    group: {
      id: "warehouse",
      label: "分仓管理",
      icon: Building2,
      children: warehouseNavChildren,
    },
  },
  {
    type: "group",
    group: {
      id: "warzone",
      label: "战区管理",
      icon: Swords,
      children: warzoneNavChildren,
    },
  },
  {
    type: "group",
    group: {
      id: "hr",
      label: "人事管理",
      icon: IdCard,
      children: hrNavChildren,
    },
  },
  {
    type: "group",
    group: {
      id: "unit-profit",
      label: "单位盈亏管理",
      icon: TrendingUp,
      children: unitProfitNavChildren,
    },
  },
  { type: "item", item: { path: "/finance-notice", label: "财务通知", icon: Megaphone, moduleKey: "finance_notice" } },
  {
    type: "group",
    group: {
      id: "product-settlement",
      label: "业务域结算",
      icon: Scale,
      children: [
        {
          path: "/product-settlement",
          label: "产品结算金额设定",
          icon: Scale,
          moduleKey: "product_settlement",
        },
        {
          path: "/product-settlement/settlement",
          label: "产品结算",
          icon: Calculator,
          moduleKey: "product_settlement",
        },
      ],
    },
  },
  { type: "item", item: { path: "/users", label: "权限分配", icon: ShieldCheck, moduleKey: "users" } },
];

const flatNavItems: NavItem[] = navEntries.flatMap((entry) =>
  entry.type === "item" ? [entry.item] : entry.group.children,
);

function isNavPathActive(pathname: string, path: string): boolean {
  if (path === "/") return pathname === "/" || pathname === "";
  if (path === "/product-settlement") {
    return (
      pathname === "/product-settlement"
      || pathname === "/product-settlement/commission-overview"
    );
  }
  return pathname === path || pathname.startsWith(`${path}/`);
}

function NavLinkRow({
  item,
  active,
  onNavigate,
  badge,
  nested = false,
}: {
  item: NavItem;
  active: boolean;
  onNavigate?: () => void;
  badge?: number;
  nested?: boolean;
}) {
  const Icon = item.icon;
  return (
    <Link
      to={item.path}
      onClick={onNavigate}
      className={cn(
        "flex items-center gap-3 rounded-lg py-2.5 text-sm transition-colors",
        nested ? "px-3 pl-9" : "px-3",
        active
          ? "bg-primary text-primary-foreground"
          : "text-white/70 hover:bg-white/10 hover:text-white",
      )}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span className="flex-1">{item.label}</span>
      {typeof badge === "number" && badge > 0 && (
        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold text-amber-950">
          {badge > 99 ? "99+" : badge}
        </span>
      )}
    </Link>
  );
}

function SidebarContent({
  onNavigate,
  canView,
  hrReminderTotal = 0,
}: {
  onNavigate?: () => void;
  canView: (key: ModuleKey) => boolean;
  hrReminderTotal?: number;
}) {
  const location = useLocation();
  const pathname = location.pathname;

  const activeGroupIds = useMemo(() => {
    return navEntries
      .filter((e): e is Extract<NavEntry, { type: "group" }> => e.type === "group")
      .filter((e) => e.group.children.some((c) => isNavPathActive(pathname, c.path)))
      .map((e) => e.group.id);
  }, [pathname]);

  const [openGroupIds, setOpenGroupIds] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(activeGroupIds.map((id) => [id, true])),
  );

  useEffect(() => {
    if (activeGroupIds.length === 0) return;
    setOpenGroupIds((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const id of activeGroupIds) {
        if (!next[id]) {
          next[id] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeGroupIds]);

  function toggleGroup(groupId: string) {
    setOpenGroupIds((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  }

  return (
    <div className="flex h-full flex-col">
      {/* Logo */}
      <div className="flex h-16 items-center gap-3 border-b border-white/10 px-6">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary">
          <BarChart3 className="h-5 w-5 text-primary-foreground" />
        </div>
        <div>
          <h1 className="text-sm font-bold text-white">柜柜战区管理系统</h1>
          <p className="text-xs text-white/50">GuiGui Theater Manager</p>
        </div>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto p-3">
        {navEntries.map((entry) => {
          if (entry.type === "item") {
            const item = entry.item;
            if (!canView(item.moduleKey)) return null;
            return (
              <NavLinkRow
                key={item.path}
                item={item}
                active={isNavPathActive(pathname, item.path)}
                onNavigate={onNavigate}
              />
            );
          }

          const visibleChildren = entry.group.children.filter((c) => canView(c.moduleKey));
          if (visibleChildren.length === 0) return null;
          const GroupIcon = entry.group.icon;
          const childActive = entry.group.children.some((c) =>
            isNavPathActive(pathname, c.path),
          );
          const isOpen = Boolean(openGroupIds[entry.group.id]);
          const groupBadge =
            entry.group.id === "hr" && canView("hr_management") && hrReminderTotal > 0
              ? hrReminderTotal
              : 0;

          return (
            <div key={entry.group.id} className="space-y-1">
              <button
                type="button"
                onClick={() => toggleGroup(entry.group.id)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors",
                  childActive
                    ? "bg-white/10 text-white"
                    : "text-white/70 hover:bg-white/10 hover:text-white",
                )}
              >
                <GroupIcon className="h-4 w-4 shrink-0" />
                <span className="flex-1 text-left">{entry.group.label}</span>
                {groupBadge > 0 && (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold text-amber-950">
                    {groupBadge > 99 ? "99+" : groupBadge}
                  </span>
                )}
                <ChevronDown
                  className={cn(
                    "h-4 w-4 shrink-0 opacity-70 transition-transform",
                    isOpen ? "rotate-0" : "-rotate-90",
                  )}
                />
              </button>
              {isOpen &&
                visibleChildren.map((item) => (
                  <NavLinkRow
                    key={item.path}
                    item={item}
                    nested
                    active={isNavPathActive(pathname, item.path)}
                    onNavigate={onNavigate}
                    badge={
                      item.moduleKey === "hr_management" ? hrReminderTotal : undefined
                    }
                  />
                ))}
            </div>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-4">
        <p className="text-xs text-white/40">© 2025 柜柜战区管理系统</p>
      </div>
    </div>
  );
}

export default function Layout() {
  const { user, logout } = useAuth();
  const { notifications, unreadCount, markNotificationRead, markAllNotificationsRead } = useData();
  const { canView, isSuperadmin, canViewHr } = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [hrReminderTotal, setHrReminderTotal] = useState(0);

  useEffect(() => {
    if (!canViewHr && !isSuperadmin) {
      setHrReminderTotal(0);
      return;
    }
    let cancelled = false;
    hrProfilesApi
      .reminders()
      .then((r) => {
        if (!cancelled) setHrReminderTotal(r.total || 0);
      })
      .catch(() => {
        if (!cancelled) setHrReminderTotal(0);
      });
    return () => {
      cancelled = true;
    };
  }, [canViewHr, isSuperadmin, location.pathname]);

  const pageTitle =
    flatNavItems.find((item) => isNavPathActive(location.pathname, item.path))?.label ||
    MODULE_DEFS.find((m) => m.path === location.pathname)?.label ||
    "数据看板";
  const isWideTablePage = location.pathname.replace(/\/$/, "") === "/sales-records";

  const roleLabel = user
    ? (user.role === "superadmin" ? "超级管理员" : (ROLE_LABELS[user.role] || "自定义权限"))
    : "";
  const avatarColor = isSuperadmin
    ? "bg-violet-500 text-white"
    : "bg-primary text-primary-foreground";

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  return (
    <div className="flex h-screen overflow-hidden bg-muted/30">
      <aside className="hidden w-64 shrink-0 bg-sidebar lg:block">
        <SidebarContent canView={canView} hrReminderTotal={hrReminderTotal} />
      </aside>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="w-64 p-0 bg-sidebar">
          <SidebarContent
            onNavigate={() => setMobileOpen(false)}
            canView={canView}
            hrReminderTotal={hrReminderTotal}
          />
        </SheetContent>
      </Sheet>

      <div className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between border-b bg-background px-4 lg:px-6">
          <div className="flex items-center gap-3">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="lg:hidden">
                  <Menu className="h-5 w-5" />
                </Button>
              </SheetTrigger>
            </Sheet>
            <h2 className="text-lg font-semibold">{pageTitle}</h2>
          </div>

          <div className="flex items-center gap-3">
            {isSuperadmin && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="relative">
                    <Bell className="h-5 w-5" />
                    {unreadCount > 0 && (
                      <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
                        {unreadCount > 99 ? "99+" : unreadCount}
                      </span>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-[28rem] max-h-[560px] overflow-y-auto">
                  <DropdownMenuLabel className="flex items-center justify-between">
                    <span className="flex items-center gap-2">
                      <Bell className="h-4 w-4" />
                      成本变更通知
                    </span>
                    {unreadCount > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={markAllNotificationsRead}
                      >
                        <CheckCheck className="mr-1 h-3 w-3" />
                        全部已读
                      </Button>
                    )}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {notifications.length === 0 ? (
                    <div className="py-8 text-center text-sm text-muted-foreground">
                      <Bell className="mx-auto mb-2 h-8 w-8 opacity-30" />
                      暂无通知
                    </div>
                  ) : (
                    notifications.slice(0, 50).map((notif) => (
                      <DropdownMenuItem
                        key={notif.id}
                        className="flex-col items-start py-3 cursor-pointer"
                        onClick={() => markNotificationRead(notif.id)}
                      >
                        <div className="flex w-full items-start gap-2">
                          {!notif.read && (
                            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500" />
                          )}
                          <div className={cn("flex-1 min-w-0", notif.read && "ml-4 opacity-60")}>
                            <p className="text-sm font-medium">{notif.title}</p>
                            <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap break-words leading-relaxed">
                              {notif.message}
                            </p>
                            <p className="text-[10px] text-muted-foreground mt-1.5">
                              {formatDateTime(notif.timestamp)}
                            </p>
                          </div>
                        </div>
                      </DropdownMenuItem>
                    ))
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="flex items-center gap-2 px-2">
                  <Avatar className="h-8 w-8">
                    <AvatarFallback className={cn("text-xs", avatarColor)}>
                      {user?.name?.[0] || "U"}
                    </AvatarFallback>
                  </Avatar>
                  <div className="hidden text-left sm:block">
                    <p className="text-sm font-medium leading-none">{user?.name}</p>
                    <p className="text-xs text-muted-foreground">{roleLabel}</p>
                  </div>
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuLabel>
                  <p className="text-sm font-medium">{user?.name}</p>
                  <p className="text-xs text-muted-foreground">@{user?.username}</p>
                  <p className="text-xs text-primary mt-1">{roleLabel}</p>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleLogout} className="text-destructive focus:text-destructive">
                  <LogOut className="mr-2 h-4 w-4" />
                  退出登录
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 lg:p-6 scrollbar-thin">
          <div
            className={cn(
              "mx-auto w-full animate-fade-in",
              isWideTablePage ? "max-w-none" : "max-w-7xl",
            )}
          >
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
