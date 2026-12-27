// Every workflow this app serves, in one list (the route hands it to Inngest).
import { auditWorkflow } from "./audit";
import { makeFixWorkflow, openPrWorkflow } from "./fix";
import { digestOrgWorkflow, digestWeeklyWorkflow } from "./digest";
import { sweepWorkflow } from "./sweep";
import { dunningWorkflow } from "./dunning";
import { reconcileWorkflow } from "./reconcile";

export const functions = [auditWorkflow, makeFixWorkflow, openPrWorkflow, sweepWorkflow, digestWeeklyWorkflow, digestOrgWorkflow, dunningWorkflow, reconcileWorkflow];
