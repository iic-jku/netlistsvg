* Two-stage Miller amplifier
.subckt miller vinp vinn vout vdd vss
Iref vdd vb 10u
M8 vb vb vss vss nmos w=4u l=1u
M5 p vb vss vss nmos w=8u l=1u
M1 x vinn p vss nmos w=20u l=0.5u
M2 y vinp p vss nmos w=20u l=0.5u
M3 x x vdd vdd pmos w=10u l=1u
M4 y x vdd vdd pmos w=10u l=1u
M6 vout y vdd vdd pmos w=40u l=0.5u
M7 vout vb vss vss nmos w=16u l=1u
RZ y z 2k
CC z vout 1p
CL vout vss 5p
.ends
