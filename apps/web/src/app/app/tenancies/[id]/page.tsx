"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarRange, Camera, ClipboardList, User, type LucideIcon } from "lucide-react";
import { useTenancy, useCreateInspection, type TenancyInspectionSummary } from "@/lib/hooks/usePortfolio";
import { LoadingState, ErrorState } from "@/components/States";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardPanel } from "@/components/ui/card";
import { CreateInvitationModal } from "./CreateInvitationModal";
import { InvitationCard } from "./InvitationCard";

interface TenancyPageProps {
  params: { id: string };
}

function inspectionBadgeVariant(status: string): "success" | "error" | "outline" | "info" {
  if (status === "COMPLETED") return "success";
  if (status === "CANCELLED") return "error";
  if (status === "DRAFT") return "outline";
  return "info";
}

export default function TenancyPage({ params }: TenancyPageProps) {
  const { data: tenancy, isLoading, error } = useTenancy(params.id);
  const [showCreateInvitationModal, setShowCreateInvitationModal] = useState(false);
  const { mutate: createInspection, isPending: isCreatingInspection } = useCreateInspection(params.id);

  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState message={error.message} />;
  if (!tenancy) return <ErrorState message="Tenancy not found" />;

  const startDate = new Date(tenancy.startDate);
  const endDate = tenancy.endDate ? new Date(tenancy.endDate) : null;
  const invitations = tenancy.invitations || [];
  const inspections = tenancy.inspections || [];
  const hasDraftInspection = inspections.some((i) => i.status === "DRAFT");
  const activeInvitation = invitations.find((inv: any) => inv.status === "PENDING" || inv.status === "ACCEPTED");
  const latestInvitation = activeInvitation ?? invitations[0];
  const evidenceCount = inspections.reduce((sum, i: TenancyInspectionSummary) => sum + i.evidenceCount, 0);
  const latestInspection = inspections[0];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight text-navy">{tenancy.property.displayName}</h1>
        <p className="text-sm text-muted-foreground">
          {tenancy.unit.label} · {tenancy.property.addressLine1}, {tenancy.property.city}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <SummaryTile
          icon={CalendarRange}
          label="Lease"
          value={endDate ? `${startDate.toLocaleDateString()} – ${endDate.toLocaleDateString()}` : "Open-ended"}
        />
        <SummaryTile icon={User} label="Tenant" value={latestInvitation?.tenantFullName ?? "Not invited yet"} />
        <SummaryTile
          icon={ClipboardList}
          label="Inspections"
          value={String(inspections.length)}
          hint={latestInspection ? latestInspection.status.replace(/_/g, " ") : undefined}
        />
        <SummaryTile icon={Camera} label="Evidence Captured" value={String(evidenceCount)} />
      </div>

      <section className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold">Inspections</h2>
          {!hasDraftInspection && (
            <Button
              size="sm"
              variant="outline"
              loading={isCreatingInspection}
              onClick={() => createInspection({ type: "MOVE_OUT" })}
            >
              + Create Inspection
            </Button>
          )}
        </div>

        {inspections.length === 0 ? (
          <Card className="border-dashed">
            <CardPanel className="py-8 text-center text-sm text-muted-foreground">
              No inspection yet. Create one before inviting the tenant to capture it.
            </CardPanel>
          </Card>
        ) : (
          <Card>
            <CardPanel className="flex flex-col gap-3">
              {inspections.map((i) => (
                <Link
                  key={i.id}
                  href={`/app/inspections/${i.id}`}
                  className="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-accent"
                >
                  <span className="text-muted-foreground">{i.type.replace(/_/g, " ")}</span>
                  <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Camera className="size-3.5" />
                      {i.evidenceCount}
                    </span>
                    <Badge variant="outline">{i.analysisStatus.replace(/_/g, " ")}</Badge>
                    <Badge variant={inspectionBadgeVariant(i.status)}>{i.status.replace(/_/g, " ")}</Badge>
                  </div>
                </Link>
              ))}
            </CardPanel>
          </Card>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold">Tenant Invitation</h2>
          {!activeInvitation && (
            <Button size="sm" onClick={() => setShowCreateInvitationModal(true)}>
              + Invite Tenant
            </Button>
          )}
        </div>

        {activeInvitation ? (
          <InvitationCard invitation={activeInvitation} tenancyId={params.id} />
        ) : (
          <Card className="border-dashed">
            <CardPanel className="py-8 text-center text-sm text-muted-foreground">
              No active invitation. Create one to send to a tenant.
            </CardPanel>
          </Card>
        )}
      </section>

      {showCreateInvitationModal && (
        <CreateInvitationModal tenancyId={params.id} onClose={() => setShowCreateInvitationModal(false)} />
      )}
    </div>
  );
}

function SummaryTile({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  hint?: string | undefined;
}) {
  return (
    <Card>
      <CardPanel className="flex flex-col gap-2 p-4">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Icon className="size-4" />
          <span className="text-xs font-medium tracking-wide uppercase">{label}</span>
        </div>
        <p className="truncate text-lg font-semibold text-navy" title={value}>
          {value}
        </p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardPanel>
    </Card>
  );
}
