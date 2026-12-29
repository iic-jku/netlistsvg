* Bandgap reference with PNP transistors
.subckt bandgap vref vdd vss
XA1 vx vy g vdd vss opamp
M1 vx g vdd vdd pmos w=10u l=2u
M2 vy g vdd vdd pmos w=10u l=2u
M3 vref g vdd vdd pmos w=10u l=2u
R1 vy ve2 10k
R2 vref ve3 95k
Q1 vss vss vx pnp
Q2 vss vss ve2 pnp m=8
Q3 vss vss ve3 pnp
.ends
.subckt opamp inn inp out vdd vss
.ends
