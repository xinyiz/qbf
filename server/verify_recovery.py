"""
verify_recovery.py
Compares ideal vs noisy IonQ simulator to verify self-healing recovery
with the updated circuit (Rx+Rz + long-range CX).

I₃ is computed using a reference qubit R that starts Bell-paired with the
damaged qubit C. This breaks the pure-state degeneracy and allows I₃ to
be meaningfully negative when scrambling distributes information in a
genuinely quantum (non-pairwise) way.

Setup:
  - Reference qubit R (index 0 in the extended circuit)
  - Data qubits Q0..Q4 (indices 1..5)
  - R and C start in a Bell pair: |Φ+⟩ = (|00⟩ + |11⟩)/√2
  - Bath qubits get H (as in the real protocol)
  - Scrambling U applied to data qubits only
  - I₃(R : C : D) computed on the 6-qubit state, where:
      R = reference qubit
      C = damaged qubit
      D = all other data qubits (4 qubits)
"""
import os
import numpy as np
from dotenv import load_dotenv
from qiskit_ionq import IonQProvider
from qiskit import QuantumCircuit
from qiskit.quantum_info import Statevector, DensityMatrix, partial_trace
# quantum_circuit.py lives in api/ (deployed as a Vercel function); make it importable
import sys as _sys, os as _os
_sys.path.insert(0, _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), '..', 'api'))

from quantum_circuit import (
    generate_gate_sequence,
    simulate_all_phases,
    build_hardware_circuits,
    compute_fidelity,
    apply_gates,
)

load_dotenv()

N_QUBITS = 5
DAMAGED_QUBIT = 2
SHOTS = 4096
SEED = 42
NOISE_MODEL = "forte-1"

provider = IonQProvider(os.getenv('IONQ_API_KEY'))
sim = provider.get_backend('ionq_simulator')

print("=" * 70)
print("Self-Healing Recovery Verification (Rx+Rz + long-range CX)")
print(f"  Qubits: {N_QUBITS}, Damaged: Q{DAMAGED_QUBIT}, Seed: {SEED}")
print(f"  Shots: {SHOTS}, Noise model: {NOISE_MODEL}")
print("=" * 70)


def von_neumann_entropy(rho):
    """S(ρ) = -Tr(ρ log₂ ρ)"""
    if isinstance(rho, DensityMatrix):
        eigs = np.linalg.eigvalsh(rho.data)
    else:
        eigs = np.linalg.eigvalsh(rho)
    eigs = eigs[eigs > 1e-15]
    return float(-np.sum(eigs * np.log2(eigs)))


def compute_I3_with_reference(n_qubits, n_layers, damaged_qubit, seed):
    """
    Compute I₃(R:C:D) using a reference qubit Bell-paired with the damaged qubit.

    Extended circuit layout (n_qubits + 1 total):
      qubit 0         = Reference (Bell-paired with damaged qubit)
      qubits 1..n     = Data qubits Q0..Q(n-1)

    After scrambling, the reference qubit is TRACED OUT, leaving the
    n-qubit data system in a mixed state. I₃ is then computed on the
    mixed data qubits with partition:
      R = first half of non-damaged qubits
      C = damaged qubit
      D = second half of non-damaged qubits
    """
    layers = generate_gate_sequence(n_qubits, n_layers, seed)
    n_total = n_qubits + 1  # reference + data
    qc = QuantumCircuit(n_total)

    # Bell pair between reference (qubit 0) and damaged qubit (qubit damaged_qubit + 1)
    c_idx = damaged_qubit + 1
    qc.h(0)
    qc.cx(0, c_idx)

    # Init: H on bath qubits (all data qubits except damaged)
    for q in range(n_qubits):
        if q != damaged_qubit:
            qc.h(q + 1)  # offset by 1 for reference qubit

    # Scrambling U on data qubits only (offset all qubit indices by 1)
    for layer in layers:
        for gate in layer:
            if gate[0] == 'rx':
                qc.rx(gate[1], gate[2] + 1)
            elif gate[0] == 'rz':
                qc.rz(gate[1], gate[2] + 1)
            elif gate[0] == 'cx':
                qc.cx(gate[1] + 1, gate[2] + 1)
            elif gate[0] == 'h':
                qc.h(gate[1] + 1)

    sv = Statevector(qc)
    rho_full = DensityMatrix(sv)

    # Trace out the reference qubit (index 0) → mixed n-qubit state
    rho_data = partial_trace(rho_full, [0])

    # Partition on the data qubits (indices 0..n-1 in rho_data):
    #   C = [damaged_qubit]
    #   R = first half of others
    #   D = second half of others
    others = [q for q in range(n_qubits) if q != damaged_qubit]
    R = others[:len(others) // 2]
    C = [damaged_qubit]
    D = others[len(others) // 2:]

    def entropy(subsystem):
        trace_out = [q for q in range(n_qubits) if q not in subsystem]
        if not trace_out:
            return von_neumann_entropy(rho_data)
        rho_sub = partial_trace(rho_data, trace_out)
        return von_neumann_entropy(rho_sub)

    S_R = entropy(R)
    S_C = entropy(C)
    S_D = entropy(D)
    S_RC = entropy(R + C)
    S_RD = entropy(R + D)
    S_CD = entropy(C + D)
    S_RCD = entropy(R + C + D)

    I3 = S_R + S_C + S_D - S_RC - S_RD - S_CD + S_RCD
    return I3


# --- Sweep layers 1-4 ---
print(f"\n{'Layers':<8} {'Purity(Q2)':<13} {'I3(R:C:D)':<13} {'Interpretation'}")
print("-" * 70)

layer_results = []
for n_layers in range(1, 5):
    snapshots = simulate_all_phases(N_QUBITS, n_layers, DAMAGED_QUBIT, SEED)

    # Post-scramble purity of damaged qubit
    scramble_snaps = [s for s in snapshots if s['phase'] == 'scramble']
    last_scramble = scramble_snaps[-1] if scramble_snaps else None
    purity_q2 = last_scramble['qubits'][DAMAGED_QUBIT]['purity'] if last_scramble else None

    I3 = compute_I3_with_reference(N_QUBITS, n_layers, DAMAGED_QUBIT, SEED)

    if purity_q2 < 0.52:
        interp = "Maximally mixed, strongly scrambled"
    elif purity_q2 < 0.65:
        interp = "Well mixed, meaningfully scrambled"
    else:
        interp = "Weakly scrambled"

    print(f"{n_layers:<8} {purity_q2:<13.4f} {I3:<13.3f} {interp}")
    layer_results.append((n_layers, purity_q2, I3))

# --- Fidelity comparison (ideal vs noisy) ---
print(f"\n{'Layers':<8} {'I3':<10} {'Ideal Fid':<13} {'Noisy Fid':<13}")
print("-" * 55)

for n_layers, purity_q2, I3 in layer_results:
    circuits, _ = build_hardware_circuits(N_QUBITS, n_layers, DAMAGED_QUBIT, SEED)

    # Ideal (no noise model)
    ideal_counts = {}
    for basis, qc in circuits.items():
        job = sim.run(qc, shots=SHOTS)
        ideal_counts[basis] = job.result().get_counts()

    ideal_fid = compute_fidelity(
        ideal_counts['Z'], ideal_counts['X'], ideal_counts['Y'],
        DAMAGED_QUBIT, N_QUBITS, SHOTS
    )

    # Noisy
    noisy_counts = {}
    for basis, qc in circuits.items():
        job = sim.run(qc, shots=SHOTS, noise_model=NOISE_MODEL)
        noisy_counts[basis] = job.result().get_counts()

    noisy_fid = compute_fidelity(
        noisy_counts['Z'], noisy_counts['X'], noisy_counts['Y'],
        DAMAGED_QUBIT, N_QUBITS, SHOTS
    )

    print(f"{n_layers:<8} {I3:<10.2f} {ideal_fid['fidelity']:<13} {noisy_fid['fidelity']:<13}")

print("\n" + "=" * 70)
print("Done.")
