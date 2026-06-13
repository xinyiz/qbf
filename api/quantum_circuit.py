"""
quantum_circuit.py
==================
Quantum Butterfly Field — circuit construction module.

Implements the self-healing protocol from Sinitsyn & Yan (2020):
  Recovery of Damaged Information and the Out-of-Time-Ordered Correlators
  Physical Review Letters 125, 040605

TWO-TRACK ARCHITECTURE
-----------------------
  HARDWARE TRACK  — runs two Z-basis circuits on IonQ QPU: one for damage
                    fidelity, one for heal fidelity. The damaged qubit starts
                    in |0⟩, so Z-basis alone gives exact fidelity.
  SIMULATOR TRACK — computes exact statevector + density matrices per gate
                    layer. Drives smooth real-time animation in the browser.
                    Also extracts exact fidelity at damage and heal endpoints.

DAMAGE MECHANISM
----------------
  Ancilla entanglement (non-selective measurement), faithful to the paper:
    1. An ancilla qubit is prepared in |+⟩
    2. CNOT(ancilla → damaged_qubit) entangles them
    3. Ancilla is discarded (traced out) — severs damaged qubit's correlations
       with the field without a projective mid-circuit collapse.

VISUAL DATA
-----------
  Per-qubit:  purity only (Bloch vector removed — not needed for storytelling)
  Per-pair:   entanglement entropy (drives thread thickness between butterflies)
  Scalar:     fidelity score from hardware (anchors damaged butterfly recovery)
"""

import logging
import numpy as np
from qiskit import QuantumCircuit
from qiskit.quantum_info import Statevector, DensityMatrix, partial_trace

log = logging.getLogger('qbf.circuit')


# ---------------------------------------------------------------------------
# Gate sequence helpers
# ---------------------------------------------------------------------------

def validate_gate_structure(layers: list, n_qubits: int) -> list[str]:
    """
    Cheap structural checks on the gate sequence (no simulation).

    Returns a list of failure messages (empty = all passed).

    Checks:
      1. CX connectivity — every qubit participates in at least one CX across
         all layers (ensures full scrambling coverage)
      2. No repeated CX pairs within any single layer
      3. No CX conflicts within any single layer (a qubit in two CX gates)
    """
    errors = []

    # Collect CX gates per layer + overall qubit coverage
    touched = set()
    for li, layer in enumerate(layers):
        cx_pairs = [(g[1], g[2]) for g in layer if g[0] == 'cx']

        # Check 2: no repeated pairs within a layer
        pair_set = set()
        for p in cx_pairs:
            canon = (min(p), max(p))
            if canon in pair_set:
                errors.append(f'Layer {li}: repeated CX pair {canon}')
            pair_set.add(canon)

        # Check 3: no CX conflicts (qubit used in multiple CX gates)
        cx_qubits = []
        for c, t in cx_pairs:
            cx_qubits.extend([c, t])
        if len(cx_qubits) != len(set(cx_qubits)):
            errors.append(f'Layer {li}: CX conflict — a qubit appears in multiple CX gates')

        touched.update(cx_qubits)

    # Check 1: all qubits touched across all layers
    missing = set(range(n_qubits)) - touched
    if missing:
        errors.append(f'Qubits {sorted(missing)} never appear in any CX gate')

    return errors


def validate_circuit_physics(
    layers: list,
    n_qubits: int,
    damaged_qubit: int,
    min_fidelity: float = 0.6,
) -> list[str]:
    """
    Physics validation via exact statevector simulation.

    Returns a list of failure messages (empty = all passed).

    Checks:
      4. Scrambling quality — damaged qubit purity should be near 0.5
         (maximally mixed = information fully spread)
      5. Damage mechanism — purity stays near 0.5 after ancilla damage
      6. Recovery fidelity — F(|0⟩) > min_fidelity after healing U†
    """
    errors = []
    ancilla = n_qubits
    total = n_qubits + 1

    # Build full circuit: init → scramble → damage → heal
    qc = QuantumCircuit(total)
    for q in range(n_qubits):
        if q != damaged_qubit:
            qc.h(q)

    apply_gates(qc, layers)

    # Check 4: scrambling quality — damaged qubit purity near 0.5
    sv_scrambled = Statevector(qc)
    rho_scrambled = _trace_out_ancilla(sv_scrambled, n_qubits)
    trace_out = [i for i in range(n_qubits) if i != damaged_qubit]
    rho_q = partial_trace(rho_scrambled, trace_out).data
    scramble_purity = float(np.real(np.trace(rho_q @ rho_q)))
    if scramble_purity > 0.7:
        errors.append(
            f'Weak scrambling: damaged qubit purity {scramble_purity:.3f} '
            f'(want ≤ 0.7, ideal ~ 0.5)'
        )

    # Apply damage
    qc.h(ancilla)
    qc.cx(ancilla, damaged_qubit)

    # Check 5: damage mechanism — purity near 0.5
    sv_damaged = Statevector(qc)
    rho_damaged = _trace_out_ancilla(sv_damaged, n_qubits)
    rho_q_dmg = partial_trace(rho_damaged, trace_out).data
    damage_purity = float(np.real(np.trace(rho_q_dmg @ rho_q_dmg)))
    if damage_purity > 0.55:
        errors.append(
            f'Damage mechanism weak: purity {damage_purity:.3f} '
            f'(want ≤ 0.55, ideal = 0.5)'
        )

    # Apply healing U†
    apply_inverse_gates(qc, layers)

    # Check 6: recovery fidelity
    sv_healed = Statevector(qc)
    rho_healed = _trace_out_ancilla(sv_healed, n_qubits)
    f_heal = extract_simulator_fidelity(rho_healed, damaged_qubit, n_qubits)
    if f_heal < min_fidelity:
        errors.append(
            f'Recovery fidelity too low: {f_heal:.3f} (want ≥ {min_fidelity})'
        )

    log.info(
        'Circuit physics: scramble_purity=%.3f, damage_purity=%.3f, f_heal=%.3f',
        scramble_purity, damage_purity, f_heal,
    )
    return errors


def _fallback_layers() -> list:
    """
    Hardcoded gate sequence known to pass all validation checks.

    Generated from seed=0 with n_qubits=5, n_layers=3.
    scramble_purity=0.512, damage_purity=0.500, f_heal=0.863.
    """
    return [
        [
            ('rx', 4.002148315014479, 0), ('rx', 1.6951199159934145, 1),
            ('rx', 0.25744424357926954, 2), ('rx', 0.10384619671527331, 3),
            ('rx', 5.109927617709579, 4), ('rz', 5.735012432197602, 0),
            ('rz', 3.811604993109835, 1), ('rz', 4.583562073612696, 2),
            ('rz', 3.415696558991173, 3), ('rz', 5.8752333142921085, 4),
            ('cx', 3, 2), ('cx', 0, 1),
        ],
        [
            ('rx', 5.3872299529679575, 0), ('rx', 0.21102439329246717, 1),
            ('rx', 4.584560380312186, 2), ('rx', 1.1036768144935105, 3),
            ('rx', 5.423513122375916, 4), ('rz', 3.402101183476623, 0),
            ('rz', 1.8831453470115125, 1), ('rz', 2.6558221377616955, 2),
            ('rz', 0.17793774164533058, 3), ('rz', 0.7808948568301981, 4),
            ('cx', 4, 3), ('cx', 2, 1),
        ],
        [
            ('rx', 2.4107171716328644, 0), ('rx', 6.265654816724269, 1),
            ('rx', 6.1627701893613205, 2), ('rx', 4.3073873243438365, 3),
            ('rx', 4.086956167564611, 4), ('rz', 4.325638382299154, 0),
            ('rz', 2.4436653767928673, 1), ('rz', 0.8488363754081273, 2),
            ('rz', 4.533244938408841, 3), ('rz', 3.3008985600427674, 4),
            ('cx', 2, 3), ('cx', 1, 4),
        ],
    ]


_MAX_RETRIES = 3


def generate_validated_gate_sequence(
    n_qubits: int,
    n_layers: int,
    damaged_qubit: int,
    seed: int,
) -> tuple[list, int]:
    """
    Generate a gate sequence that passes all structural + physics checks.

    Retries with incrementing seeds up to _MAX_RETRIES times. Falls back to
    a hardcoded known-good sequence if all attempts fail.
    Returns (layers, used_seed).  Seed = -1 for the fallback.
    """
    for attempt in range(_MAX_RETRIES):
        trial_seed = seed + attempt
        layers = generate_gate_sequence(n_qubits, n_layers, trial_seed)

        struct_errors = validate_gate_structure(layers, n_qubits)
        if struct_errors:
            log.warning('Seed %d: structural issues: %s', trial_seed, struct_errors)
            continue

        physics_errors = validate_circuit_physics(layers, n_qubits, damaged_qubit)
        if physics_errors:
            log.warning('Seed %d: physics issues: %s', trial_seed, physics_errors)
            continue

        log.info('Seed %d: all checks passed (attempt %d)', trial_seed, attempt + 1)
        return layers, trial_seed

    log.warning(
        'All %d seeds failed (starting seed=%d). Using fallback circuit.',
        _MAX_RETRIES, seed,
    )
    return _fallback_layers(), -1


def generate_gate_sequence(n_qubits: int, n_layers: int, seed: int) -> list:
    """
    Generate a reproducible random scrambling unitary U.

    Each layer: Rx(random) + Rz(random) on every qubit,
    then 2 random disjoint CX pairs from an all-to-all shuffle.

    "Fast scrambler" design: random all-to-all disjoint pairings spread
    entanglement in O(log n) layers vs O(n) for nearest-neighbor chains.
    With 5 qubits and 3 layers this gives 6 total CX gates per layer cycle
    (2 pairs × 3 layers), achieving strong scrambling (I₃ < -0.5) while
    keeping the total gate count low enough for noisy fidelity ≥ 0.7.

    Rx + Rz is a universal single-qubit gate set. Rx rotates between Z
    and X bases, ensuring CX gates always produce real entanglement
    (avoids the double-H cancellation problem where init H + scramble H = I).

    Returns a list of layers, where each layer is a list of gate tuples:
      ('rx', angle, qubit), ('rz', angle, qubit), ('cx', q0, q1)
    """
    rng = np.random.default_rng(seed)
    layers = []
    for _ in range(n_layers):
        layer = []
        # Rx with random angle on every qubit (basis-changing)
        for q in range(n_qubits):
            angle = float(rng.uniform(0, 2 * np.pi))
            layer.append(('rx', angle, q))
        # Rz with random angles on every qubit
        for q in range(n_qubits):
            angle = float(rng.uniform(0, 2 * np.pi))
            layer.append(('rz', angle, q))
        # Random disjoint CX pairs: shuffle all qubits, pair them up.
        # With 5 qubits this gives 2 pairs (1 qubit idles each layer).
        qubits = list(range(n_qubits))
        rng.shuffle(qubits)
        for i in range(0, n_qubits - 1, 2):
            layer.append(('cx', int(qubits[i]), int(qubits[i + 1])))
        layers.append(layer)
    return layers


def _apply_gate(qc: QuantumCircuit, gate_tuple: tuple) -> None:
    """Apply a single gate tuple to a circuit."""
    gate, *args = gate_tuple
    if gate == 'h':
        qc.h(args[0])
    elif gate in ('rx', 'rz'):
        getattr(qc, gate)(args[0], args[1])
    elif gate == 'cx':
        qc.cx(args[0], args[1])


def apply_gates(qc: QuantumCircuit, gates) -> None:
    """Apply forward gate sequence U to a circuit in-place.
    Accepts either a list of layers or a flat list of gate tuples."""
    if not gates:
        return
    # Detect whether this is layers (list of lists) or flat
    if isinstance(gates[0], list):
        for layer in gates:
            for g in layer:
                _apply_gate(qc, g)
    else:
        for g in gates:
            _apply_gate(qc, g)


def apply_inverse_gates(qc: QuantumCircuit, gates) -> None:
    """
    Apply inverse gate sequence U† to a circuit in-place.
    Reversed order + negated rotation angles. H and CNOT are self-inverse.
    Accepts either a list of layers or a flat list of gate tuples.
    """
    # Flatten if layered
    if gates and isinstance(gates[0], list):
        flat = [g for layer in gates for g in layer]
    else:
        flat = gates
    for gate, *args in reversed(flat):
        if gate == 'h':
            qc.h(args[0])
        elif gate in ('rx', 'rz'):
            getattr(qc, gate)(-args[0], args[1])
        elif gate == 'cx':
            qc.cx(args[0], args[1])


def _invert_layer(layer: list) -> list:
    """Invert a single layer: reverse gate order, negate rotation angles."""
    result = []
    for gate, *args in reversed(layer):
        if gate in ('rx', 'rz'):
            result.append((gate, -args[0], args[1]))
        else:
            result.append((gate, *args))
    return result


def _trace_out_ancilla(sv: Statevector, n_qubits: int) -> DensityMatrix:
    """Trace out ancilla (last qubit index), return n_qubit density matrix."""
    return partial_trace(DensityMatrix(sv), [n_qubits])


# ---------------------------------------------------------------------------
# Hardware track — Z-basis circuits for damage and heal fidelity
# ---------------------------------------------------------------------------

def build_hardware_circuits(
    n_qubits: int = 5,
    n_layers: int = 6,
    damaged_qubit: int = 2,
    seed: int = 42,
) -> tuple[dict[str, QuantumCircuit], list]:
    """
    Build two Z-basis circuits for the HARDWARE TRACK.

    The damaged qubit starts in |0⟩ by design (bath qubits get H, damaged
    qubit does not). Since we know the initial state, fidelity simplifies to:

        F = ⟨0|ρ_final|0⟩ = P(measuring |0⟩) = (⟨Z⟩ + 1) / 2

    Z-basis alone gives exact fidelity — no X/Y tomography needed.

    Two circuits:
      'damage' — init → scramble → damage → measure (no heal)
      'heal'   — init → scramble → damage → heal → measure

    Total qubits per circuit = n_qubits + 1 (ancilla is last, never measured).

    Returns
    -------
    circuits      : dict with keys 'damage', 'heal'
    gate_sequence : gate list shared with simulator track (same seed)
    """
    layers, used_seed = generate_validated_gate_sequence(
        n_qubits, n_layers, damaged_qubit, seed,
    )
    ancilla = n_qubits
    total   = n_qubits + 1

    def _build_base(include_heal):
        qc = QuantumCircuit(total, n_qubits)

        # Phase 1: Initialization — H on bath qubits, damaged stays |0⟩
        for q in range(n_qubits):
            if q != damaged_qubit:
                qc.h(q)
        qc.barrier(label='init')

        # Phase 2: Scrambling U
        apply_gates(qc, layers)
        qc.barrier(label='scramble')

        # Phase 3: Ancilla damage (non-selective measurement)
        qc.h(ancilla)
        qc.cx(ancilla, damaged_qubit)
        qc.barrier(label='damage')

        if include_heal:
            # Phase 4: Healing U†
            apply_inverse_gates(qc, layers)
            qc.barrier(label='heal')

        # Z-basis measurement (no rotation needed)
        qc.measure(range(n_qubits), range(n_qubits))
        return qc

    return {
        'damage': _build_base(include_heal=False),
        'heal':   _build_base(include_heal=True),
    }, layers


# ---------------------------------------------------------------------------
# Simulator track — per-layer purity + entanglement snapshots
# ---------------------------------------------------------------------------

def get_qubit_purities(rho_full: DensityMatrix, n_qubits: int) -> list[dict]:
    """
    Extract per-qubit purity from the full n-qubit density matrix.

    Purity = Tr(ρ_q²) for the reduced density matrix of each qubit.
      1.0 → pure state       (butterfly crisp, sharp wings, fully opaque)
      0.0 → maximally mixed  (butterfly dissolved, blurred, near-invisible)
    """
    qubit_data = []
    for q in range(n_qubits):
        trace_out = [i for i in range(n_qubits) if i != q]
        rho_q     = partial_trace(rho_full, trace_out).data
        purity    = float(np.real(np.trace(rho_q @ rho_q)))
        qubit_data.append({'id': q, 'purity': round(purity, 4)})
    return qubit_data


def _von_neumann_entropy(rho_data: np.ndarray) -> float:
    """Von Neumann entropy S(ρ) = -Tr(ρ log₂ ρ) from a density matrix array."""
    eigenvals = np.linalg.eigvalsh(rho_data)
    eigenvals = eigenvals[eigenvals > 1e-10]
    return float(-np.sum(eigenvals * np.log2(eigenvals)))


def get_pairwise_entanglement(rho_full: DensityMatrix,
                               n_qubits: int) -> list[list[float]]:
    """
    Quantum mutual information (QMI) for every qubit pair.

    I(i:j) = S(ρ_i) + S(ρ_j) - S(ρ_ij)

    All reduced density matrices are traced from the full n-qubit state.
    QMI captures total correlations (quantum + classical) between qubits
    in the context of the full system, not just within the isolated pair.

    Returns symmetric n_qubits × n_qubits matrix.
    Range: 0.0 (uncorrelated) → 2.0 (maximally correlated).
    Maps to thread thickness + opacity between butterfly pairs.
    """
    # Pre-compute single-qubit entropies (reused across pairs)
    single_entropies = []
    for q in range(n_qubits):
        trace_out = [i for i in range(n_qubits) if i != q]
        rho_q = partial_trace(rho_full, trace_out).data
        single_entropies.append(_von_neumann_entropy(rho_q))

    matrix = [[0.0] * n_qubits for _ in range(n_qubits)]
    for i in range(n_qubits):
        for j in range(i + 1, n_qubits):
            trace_out = [q for q in range(n_qubits) if q != i and q != j]
            rho_pair  = partial_trace(rho_full, trace_out).data
            s_pair    = _von_neumann_entropy(rho_pair)
            qmi       = single_entropies[i] + single_entropies[j] - s_pair
            qmi       = round(max(0.0, qmi), 4)
            matrix[i][j] = qmi
            matrix[j][i] = qmi
    return matrix


def simulate_all_phases(
    n_qubits: int = 5,
    n_layers: int = 6,
    damaged_qubit: int = 2,
    seed: int = 42,
) -> tuple[list[dict], float, float]:
    """
    SIMULATOR TRACK — exact quantum state snapshot after every gate layer.

    Each snapshot contains:
      phase         : 'init' | 'scramble' | 'damage' | 'heal'
      layer         : sequential index
      damaged_qubit : present in 'damage' and 'heal' phases only
      qubits        : list of { id, purity } — one per qubit
      entanglement  : n_qubits × n_qubits symmetric matrix

    Ancilla is included in the circuit for correct physics but traced out
    before computing visual data — the browser never sees it.

    Returns
    -------
    snapshots  : list of snapshot dicts
    f_damage   : normalized fidelity [0,1] after damage (before heal)
    f_heal     : normalized fidelity [0,1] after full healing
    """
    layers, used_seed = generate_validated_gate_sequence(
        n_qubits, n_layers, damaged_qubit, seed,
    )
    ancilla = n_qubits
    total   = n_qubits + 1
    snapshots = []
    f_damage = 0.0
    f_heal = 0.0

    def snap(qc, phase, layer, gates=None, **extra):
        nonlocal f_damage, f_heal
        sv  = Statevector(qc)
        rho = _trace_out_ancilla(sv, n_qubits)
        entry = {
            'phase':        phase,
            'layer':        layer,
            'qubits':       get_qubit_purities(rho, n_qubits),
            'entanglement': get_pairwise_entanglement(rho, n_qubits),
        }
        if gates is not None:
            # Serialize gate tuples as JSON-friendly lists
            entry['gates'] = [list(g) for g in gates]
        entry.update(extra)
        snapshots.append(entry)

        # Extract fidelity at phase boundaries
        if phase == 'damage':
            f_damage = extract_simulator_fidelity(rho, damaged_qubit, n_qubits)
        elif phase == 'heal':
            # Overwritten each heal snapshot; final value = post-heal fidelity
            f_heal = extract_simulator_fidelity(rho, damaged_qubit, n_qubits)

    # Phase 1: Initialization — H on all qubits except damaged
    init_gates = [('h', q) for q in range(n_qubits) if q != damaged_qubit]
    qc = QuantumCircuit(total)
    for q in range(n_qubits):
        if q != damaged_qubit:
            qc.h(q)
    snap(qc, 'init', layer=0, gates=init_gates)

    # Phase 2: Scrambling — two snapshots per layer (rotations + 1st CX, then 2nd CX)
    # Keeps the two-beat waltz rhythm: 1st pair fires as cxEven, 2nd as cxOdd.
    step = 1
    for layer_gates in layers:
        cx_gates = [g for g in layer_gates if g[0] == 'cx']
        non_cx   = [g for g in layer_gates if g[0] != 'cx']
        sub_first  = non_cx + cx_gates[:1]
        sub_second = cx_gates[1:]

        apply_gates(qc, sub_first)
        snap(qc, 'scramble', layer=step, gates=sub_first)
        step += 1

        if sub_second:
            apply_gates(qc, sub_second)
            snap(qc, 'scramble', layer=step, gates=sub_second)
            step += 1

    # Phase 3: Ancilla damage
    damage_gates = [('cx', ancilla, damaged_qubit)]
    qc.h(ancilla)
    qc.cx(ancilla, damaged_qubit)
    snap(qc, 'damage', layer=step, gates=damage_gates,
         damaged_qubit=damaged_qubit)
    step += 1

    # Phase 4: Healing — two snapshots per inverted layer (2nd CX† then 1st CX† + rotations†)
    # Mirrors scramble in reverse: 2nd pair fires first, then 1st pair + rotations.
    for layer_gates in reversed(layers):
        inv_gates = _invert_layer(layer_gates)
        cx_gates = [g for g in inv_gates if g[0] == 'cx']
        non_cx   = [g for g in inv_gates if g[0] != 'cx']
        # Inverted layer is reversed, so original 2nd CX is now first
        sub_second = cx_gates[:1]
        sub_first  = cx_gates[1:] + non_cx

        if sub_second:
            apply_gates(qc, sub_second)
            snap(qc, 'heal', layer=step, gates=sub_second,
                 damaged_qubit=damaged_qubit)
            step += 1

        apply_gates(qc, sub_first)
        snap(qc, 'heal', layer=step, gates=sub_first,
             damaged_qubit=damaged_qubit)
        step += 1

    return snapshots, round(f_damage, 4), round(f_heal, 4)


# ---------------------------------------------------------------------------
# Fidelity calculation
# ---------------------------------------------------------------------------

def compute_z_fidelity(
    counts: dict,
    damaged_qubit: int,
    n_qubits: int,
    shots: int,
) -> float:
    """
    Compute fidelity with |0⟩ from Z-basis measurement counts.

    Since the damaged qubit starts in |0⟩, fidelity is simply the
    probability of measuring |0⟩:

        F = P(|0⟩) = (⟨Z⟩ + 1) / 2

    Range: [0.5, 1.0] (0.5 = no recovery, 1.0 = perfect).
    """
    p_zero = sum(
        count for bitstring, count in counts.items()
        if bitstring[n_qubits - 1 - damaged_qubit] == '0'
    ) / shots
    return float(np.clip(p_zero, 0.5, 1.0))


def extract_simulator_fidelity(
    rho_full: DensityMatrix,
    damaged_qubit: int,
    n_qubits: int,
) -> float:
    """
    Compute fidelity with |0⟩ from the exact density matrix.

    F = ⟨0|ρ_q|0⟩ = ρ_q[0,0] where ρ_q is the reduced density matrix
    of the damaged qubit after tracing out all others.

    Range: [0.5, 1.0] (0.5 = no recovery, 1.0 = perfect).
    """
    trace_out = [i for i in range(n_qubits) if i != damaged_qubit]
    rho_q = partial_trace(rho_full, trace_out).data
    return float(np.clip(np.real(rho_q[0, 0]), 0.5, 1.0))
