import { z } from "zod";
import {
  CLIENT_CATEGORIES,
  CLIENT_PRIORITIES,
} from "../shared/client-segmentation.js";

export const clientTagShape = {
  priority: z.enum(CLIENT_PRIORITIES).nullable().optional(),
  category: z.enum(CLIENT_CATEGORIES).nullable().optional(),
};
