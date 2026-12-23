# Case routing, transfers and resolution time

## Route a new case

Resolve the closest issue and product from the request. Once an entity is identified, filter by its relationship ID, not subject keywords. Use filterable fields for lookup. A text field can be readable without supporting WHERE. For an unsupported search object try a name lookup.

Follow the supplied policy in order. For resolved-case expertise, count closed cases by final Case.OwnerId unless the policy says otherwise. Retain all ties. Join aggregate tables by owner ID before choosing a winner. Keep candidates with no secondary matches using a left join. Rank using the policy's priorities and directions, never the order of rows in previews. Measure product experience independently across closed cases for the product (Case → OrderItem → Product2), including other issues. For workload count all open cases per remaining candidate, including zero via a left join. Stop once a criterion selects a unique winner. Never invent an ID tie-breaker. Do not infer zero from a partial search.

## Historical transfers and handling time

Separate case creation, assignment, transfer and closure. Current OwnerId cannot reconstruct past handoffs. Inspect history for assignment events, order by timestamp and distinguish queue changes from agent changes. Deduplicate by case and agent when counting distinct handled cases. Establish eligible agents first, then compute the requested measure on its own time window. For elapsed resolution time use closed minus created, exclude open cases and flag negative durations. Time with one agent requires assignment intervals. Report units and sample size.
