package a

func f() {
	go func() {}()
	defer g()
	defer int(x)
}
