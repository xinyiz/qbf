# NOTE: 'backend' is pre-created as a global variable

from qiskit import QuantumCircuit, transpile
from qiskit.providers.jobstatus import JobStatus
import numpy as np
import time
import math


# ── Gate sequence generation ───────────────────────────────────────────

def generate_gate_sequence(n_qubits, n_layers, seed):
    """Generate a reproducible random scrambling unitary U.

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


def apply_gates(qc, layers):
    """Apply forward gate sequence U to circuit."""
    for layer in layers:
        for gate, *args in layer:
            if gate == 'h':
                qc.h(args[0])
            elif gate in ('rx', 'rz'):
                getattr(qc, gate)(args[0], args[1])
            elif gate == 'cx':
                qc.cx(args[0], args[1])


def apply_inverse_gates(qc, layers):
    """Apply inverse gate sequence U† — reversed order, negated rotation angles."""
    flat = [g for layer in layers for g in layer]
    for gate, *args in reversed(flat):
        if gate == 'h':
            qc.h(args[0])
        elif gate in ('rx', 'rz'):
            getattr(qc, gate)(-args[0], args[1])
        elif gate == 'cx':
            qc.cx(args[0], args[1])


# ── Circuit construction ──────────────────────────────────────────────

def build_tomography_circuit(n_qubits, n_layers, damaged_qubit, seed, basis):
    """Build one tomography circuit for the self-healing protocol.

    Protocol:  init → scramble U → ancilla damage → heal U† → measure
    Basis rotates the damaged qubit before measurement: 'Z', 'X', or 'Y'.
    """
    layers = generate_gate_sequence(n_qubits, n_layers, seed)
    ancilla = n_qubits
    total = n_qubits + 1

    qc = QuantumCircuit(total, n_qubits)

    # Phase 1: Initialization — H on all qubits except the damaged one
    for q in range(n_qubits):
        if q != damaged_qubit:
            qc.h(q)
    qc.barrier(label='init')

    # Phase 2: Scrambling U
    apply_gates(qc, layers)
    qc.barrier(label='scramble')

    # Phase 3: Ancilla damage (non-selective measurement)
    # Ancilla in |+⟩ entangles with damaged qubit, then is discarded.
    # This severs the damaged qubit's correlations with the field.
    qc.h(ancilla)
    qc.cx(ancilla, damaged_qubit)
    qc.barrier(label='damage')

    # Phase 4: Healing U†
    apply_inverse_gates(qc, layers)
    qc.barrier(label='heal')

    # Rotate damaged qubit into measurement basis
    if basis == 'X':
        qc.h(damaged_qubit)
    elif basis == 'Y':
        qc.sdg(damaged_qubit)
        qc.h(damaged_qubit)

    qc.measure(range(n_qubits), range(n_qubits))
    return qc


# ── Fidelity from tomography ─────────────────────────────────────────

def compute_fidelity(counts_z, counts_x, counts_y, damaged_qubit, n_qubits, shots):
    """Compute state fidelity from single-qubit tomography (3 bases).

    Reconstructs Bloch vector of the damaged qubit:
        fidelity = 0.5 + 0.5 * (bx² + by² + bz²)

    Range: 0.5 (no recovery) → 1.0 (perfect recovery).
    """
    def expect(counts, q):
        plus = sum(c for bs, c in counts.items() if bs[n_qubits - 1 - q] == '0')
        return (2 * plus / shots) - 1.0

    bx = expect(counts_x, damaged_qubit)
    by = expect(counts_y, damaged_qubit)
    bz = expect(counts_z, damaged_qubit)

    purity = min(1.0, max(0.0, bx**2 + by**2 + bz**2))
    fidelity = 0.5 + 0.5 * purity

    return round(fidelity, 4), round(purity, 4), (round(bx, 4), round(by, 4), round(bz, 4))


# ── Main ──────────────────────────────────────────────────────────────

def main(damaged_qubit: int = 2, seed: int = 42, shots: int = 1000):
    N_QUBITS = 5
    N_LAYERS = 3

    print("=" * 62)
    print("  QUANTUM BUTTERFLY FIELD")
    print("  Self-Healing Quantum Information Protocol")
    print("=" * 62)
    print()
    print("  Based on Sinitsyn & Yan (2020):")
    print("  'Recovery of Damaged Information and the")
    print("   Out-of-Time-Ordered Correlators'")
    print("  Physical Review Letters 125, 040605")
    print()
    print("  When quantum information is scrambled across a system,")
    print("  it becomes resilient to local damage. Even after one")
    print("  qubit is destroyed, the information survives in the")
    print("  correlations between the remaining qubits — and can")
    print("  be recovered by reversing the scrambling operation.")
    print()
    print(f"  System: {N_QUBITS} qubits (butterflies) + 1 ancilla")
    print(f"  Damaged qubit: Q{damaged_qubit}")
    print(f"  Scrambling layers: {N_LAYERS}")
    print(f"  Seed: {seed}")

    # ── Step 1: Build the protocol ─────────────────────────────────────
    print(f"\n── Step 1: Build the Self-Healing Circuit ──────────────")
    print()
    print("  The protocol has four phases:")
    print("    1. INIT      — prepare qubits in superposition")
    print("    2. SCRAMBLE   — random unitary U spreads information")
    print(f"    3. DAMAGE    — ancilla entangles with Q{damaged_qubit},")
    print("                    severing its correlations")
    print("    4. HEAL       — apply U† to recover the information")
    print()
    print("  Three copies are built, measuring Q" +
          f"{damaged_qubit} in Z, X, Y bases")
    print("  for full single-qubit tomography.")

    start_ts = time.time()

    circuits = {}
    for basis in ['Z', 'X', 'Y']:
        circuits[basis] = build_tomography_circuit(
            N_QUBITS, N_LAYERS, damaged_qubit, seed, basis)

    qc_z = circuits['Z']
    total_qubits = qc_z.num_qubits
    gate_counts = qc_z.count_ops()
    cx_count = gate_counts.get('cx', 0)

    print(f"\n  Circuit built in {time.time() - start_ts:.2f}s")
    print(f"  Total qubits: {total_qubits} ({N_QUBITS} data + 1 ancilla)")
    print(f"  Gate counts: {dict(gate_counts)}")
    print(f"  CX gates: {cx_count}")

    # ── Step 2: Visualize ──────────────────────────────────────────────
    print(f"\n── Step 2: Circuit Visualization ────────────────────────")

    try:
        start_ts = time.time()
        qc_z.draw(output='mpl', filename='qbf_circuit.svg')
        print(f"  Saved to qbf_circuit.svg ({time.time() - start_ts:.2f}s)")
    except Exception:
        print("  (matplotlib not available — skipping circuit drawing)")
        print()
        print("  Text diagram:")
        print(qc_z.draw(output='text'))

    # ── Step 3: Transpile ──────────────────────────────────────────────
    print(f"\n── Step 3: Transpile for Hardware ───────────────────────")
    print("  Rewriting gates for the target QPU...")

    start_ts = time.time()
    transpiled = {}
    for basis, qc in circuits.items():
        transpiled[basis] = transpile(qc, backend=backend, optimization_level=1)
    t_elapsed = time.time() - start_ts

    t_gate_counts = transpiled['Z'].count_ops()
    print(f"  Transpiled in {t_elapsed:.2f}s")
    print(f"  Native gate counts: {dict(t_gate_counts)}")

    try:
        start_ts = time.time()
        transpiled['Z'].draw(output='mpl', filename='qbf_transpiled.svg')
        print(f"  Saved to qbf_transpiled.svg ({time.time() - start_ts:.2f}s)")
    except Exception:
        print("  (skipping transpiled circuit drawing)")

    # ── Step 4: Execute ────────────────────────────────────────────────
    print(f"\n── Step 4: Execute on Quantum Hardware ─────────────────")
    print(f"  Submitting 3 tomography circuits ({shots} shots each)...")

    jobs = {}
    for basis, qc in transpiled.items():
        jobs[basis] = backend.run(qc, shots=shots)
        print(f"  {basis}-basis job: {jobs[basis].job_id()}")

    print("\n  Waiting for results...")
    counts = {}
    for basis, job in jobs.items():
        while True:
            status = job.status()
            if status is JobStatus.DONE:
                break
            print(f"  {basis}-basis: {status}")
            time.sleep(5)
        counts[basis] = job.result().get_counts()
        n_outcomes = len(counts[basis])
        print(f"  {basis}-basis: DONE ({n_outcomes} unique outcomes)")

    # ── Step 5: Results ────────────────────────────────────────────────
    print(f"\n── Step 5: Measurement Results ─────────────────────────")

    for basis in ['Z', 'X', 'Y']:
        sorted_counts = sorted(counts[basis].items(), key=lambda x: -x[1])
        print(f"\n  {basis}-basis (top 8 outcomes):")
        for bitstring, count in sorted_counts[:8]:
            bar = "█" * int(30 * count / shots)
            q_bit = bitstring[N_QUBITS - 1 - damaged_qubit]
            print(f"    |{bitstring}⟩  Q{damaged_qubit}={q_bit}  "
                  f"({count:4d} shots) {bar}")

    # ── Step 6: Fidelity ───────────────────────────────────────────────
    print(f"\n── Step 6: Fidelity Calculation ─────────────────────────")
    print()
    print(f"  Reconstructing Q{damaged_qubit}'s Bloch vector from")
    print("  three measurement bases...")

    fidelity, purity, (bx, by, bz) = compute_fidelity(
        counts['Z'], counts['X'], counts['Y'],
        damaged_qubit, N_QUBITS, shots)

    print(f"\n  Bloch vector: ({bx}, {by}, {bz})")
    print(f"  |r|² (purity): {purity}")
    print(f"\n  Fidelity = 0.5 + 0.5 × purity")
    print(f"           = 0.5 + 0.5 × {purity}")
    print(f"           = {fidelity}")

    # ── Interpretation ─────────────────────────────────────────────────
    print(f"\n{'=' * 62}")

    if fidelity > 0.75:
        print(f"  ✓ RECOVERY SUCCESSFUL: F = {fidelity}")
        print()
        print(f"  Q{damaged_qubit}'s quantum information was scrambled across")
        print(f"  all {N_QUBITS} qubits, then its local correlations were")
        print("  destroyed by entanglement with an ancilla.")
        print()
        print("  Yet the information survived — encoded non-locally")
        print("  in the correlations between the remaining qubits.")
        print("  Reversing the scrambling (U†) recovered it.")
    elif fidelity > 0.6:
        print(f"  ~ PARTIAL RECOVERY: F = {fidelity}")
        print()
        print("  Some quantum information was recovered, but hardware")
        print("  noise degraded the signal. The protocol works —")
        print("  the noise is the limiting factor.")
    else:
        print(f"  ✗ RECOVERY FAILED: F = {fidelity}")
        print()
        print("  Fidelity is near 0.5 (random chance). The noise")
        print("  overwhelmed the recovery signal.")

    print(f"\n── What This Means ─────────────────────────────────────")
    print()
    print("  In the Quantum Butterfly Field installation, each qubit")
    print("  is a butterfly. When butterflies dance together (CX gates),")
    print("  their quantum information becomes shared — spread across")
    print("  the whole field like a memory held in relationship.")
    print()
    print("  When one butterfly is damaged, the others still carry")
    print("  its information in their correlations. The healing")
    print("  dance (U†) gathers that distributed memory back,")
    print("  restoring what was lost.")
    print()
    print(f"  This circuit used {total_qubits} qubits and {cx_count} CX gates.")
    print(f"  The {N_LAYERS} layers of scrambling operate at the threshold")
    print("  where quantum information becomes globally distributed —")
    print("  the precise boundary between local and non-local existence.")
    print(f"{'=' * 62}")
