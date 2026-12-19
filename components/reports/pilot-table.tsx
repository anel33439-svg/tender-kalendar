import { rows, type PilotReport } from "@/domain/metrics/report";

export function PilotTable({ report }: { report: PilotReport }) {
  const [head, ...body] = rows(report);
  return <div className="panel pilot-table" tabIndex={0} role="region" aria-label="Показатели по месяцам">
    <table>
      <thead><tr>{head.map(title => <th scope="col" key={title}>{title}</th>)}</tr></thead>
      <tbody>{body.map(([title, ...values]) => <tr key={title}>
        <th scope="row">{title}</th>{values.map((value, index) => <td key={head[index + 1]}>{value}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}
