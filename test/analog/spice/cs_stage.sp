* Common-source stage
.subckt cs_stage vin vout vdd vss
M1 vout vin vss vss nmos w=10u l=0.13u
RD vdd vout 5k
CL vout vss 1p
.ends
