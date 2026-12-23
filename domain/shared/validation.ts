import { z } from "zod";
import { TenderWorkflowError } from "../tenders/workflow";

export const boundedText = (max: number) => z.string().trim().min(1).max(max).refine(text => !text.includes("\0"));
export const externalUrl = boundedText(2048).refine(value => {
  const url = URL.parse(value);
  return url !== null && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
});
export function parseDomainInput<Shape extends z.ZodType>(shape: Shape, input: unknown): z.output<Shape> {
  const result = shape.safeParse(input);
  if (!result.success) throw new TenderWorkflowError("invalid_input");
  return result.data;
}
