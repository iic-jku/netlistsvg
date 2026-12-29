* Telescopic cascode with differential output
.subckt telescopic vinp vinn voutp voutn vb1 vb2 vb3 vb4 vdd vss
M1 a vinp p vss nmos w=20u l=0.2u
M2 b vinn p vss nmos w=20u l=0.2u
M3 voutn vb1 a vss nmos w=20u l=0.2u
M4 voutp vb1 b vss nmos w=20u l=0.2u
M5 voutn vb2 c vdd pmos w=40u l=0.2u
M6 voutp vb2 d vdd pmos w=40u l=0.2u
M7 c vb3 vdd vdd pmos w=40u l=0.2u
M8 d vb3 vdd vdd pmos w=40u l=0.2u
M9 p vb4 vss vss nmos w=40u l=0.5u
.ends
