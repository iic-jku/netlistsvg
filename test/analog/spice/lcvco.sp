* LC oscillator
.subckt lcvco voutp voutn vtune vb vdd vss
L1 vdd voutp 1n
L2 vdd voutn 1n
C1 voutp voutn 200f
M1 voutp voutn p vss nmos w=20u l=0.13u
M2 voutn voutp p vss nmos w=20u l=0.13u
M3 p vb vss vss nmos w=40u l=0.5u
.ends
