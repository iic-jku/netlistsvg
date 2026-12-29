* Inverting amplifier with a low pass
.subckt invamp vin vout vdd vss
R1 vin n 10k
R2 n vout 100k
C1 n vout 10p
XA1 0 n vout vdd vss opamp
.ends
.subckt opamp inp inn out vdd vss
.ends
