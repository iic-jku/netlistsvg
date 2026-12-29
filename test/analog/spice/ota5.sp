* Five-transistor OTA
.subckt ota5 vinp vinn vout vb vdd vss
M1 x vinp p vss nmos w=20u l=0.5u
M2 vout vinn p vss nmos w=20u l=0.5u
M3 x x vdd vdd pmos w=10u l=1u
M4 vout x vdd vdd pmos w=10u l=1u
M5 p vb vss vss nmos w=8u l=1u
.ends
